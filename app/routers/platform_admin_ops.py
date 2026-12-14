"""Platform-level communications gateway & backup recovery admin endpoints (/api/v1/admin/*)."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field

from app.main import AuthVerifyOut, require_admin_token, settings

router = APIRouter(
    prefix="/api/v1/admin",
    tags=["platform-admin-ops"],
    dependencies=[Depends(require_admin_token)],
)

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{1,120}$")
_BACKUP_RETENTION_DAYS = 7
_MAX_BACKUP_FILES = 30


def _ops_dir() -> Path:
    root = Path(settings.media_root) / "_platform_admin"
    root.mkdir(mode=0o750, parents=True, exist_ok=True)
    return root


def _backups_dir() -> Path:
    d = _ops_dir() / "backups"
    d.mkdir(mode=0o750, parents=True, exist_ok=True)
    return d


def _now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_iso(raw: str | None) -> datetime:
    if not raw:
        return datetime.now(UTC)
    cleaned = raw.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError:
        return datetime.now(UTC)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(mode=0o750, parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _mask_secret(secret: str) -> str:
    cleaned = secret.strip()
    if len(cleaned) <= 6:
        return "••••••"
    return f"{cleaned[:3]}••••{cleaned[-3:]}"


# ---------------------------------------------------------------------------
# Communications Hub
# ---------------------------------------------------------------------------

def _default_comm_state() -> dict[str, Any]:
    return {
        "config": {
            "whatsappEnabled": True,
            "smsEnabled": True,
            "emailSmtpEnabled": True,
            "inAppAlertsEnabled": True,
            "whatsappSender": "+967777120340",
            "whatsappPhoneId": "895446843648333",
            "whatsappTokenConfigured": False,
            "whatsappTokenMask": "",
            "smsSenderId": "SPMP-YE",
            "smsGatewayUrl": "https://sms.gateway.spareparts-ye.online/v1/send",
            "smsApiKeyConfigured": False,
            "smsApiKeyMask": "",
            "smtpSenderEmail": "noreply@spareparts-ye.online",
            "smtpHost": "smtp.spareparts-ye.online",
            "smtpPort": "587",
            "smtpPasswordConfigured": False,
            "smtpPasswordMask": "",
            "updatedAt": _now_iso(),
        },
        "logs": [],
    }


def _compute_comm_stats(logs: list[dict[str, Any]]) -> dict[str, int]:
    return {
        "total": len(logs),
        "sent": sum(1 for x in logs if x.get("status") == "SENT"),
        "delivered": sum(1 for x in logs if x.get("status") == "DELIVERED"),
        "simulated": sum(1 for x in logs if x.get("status") == "SIMULATED"),
        "failed": sum(1 for x in logs if x.get("status") == "FAILED"),
    }


def _load_comm_state() -> dict[str, Any]:
    state = _read_json(_ops_dir() / "communications.json", None)
    if not isinstance(state, dict) or "config" not in state or "logs" not in state:
        state = _default_comm_state()
    return state


class CommConfigPatchIn(BaseModel):
    whatsappEnabled: bool | None = None
    smsEnabled: bool | None = None
    emailSmtpEnabled: bool | None = None
    inAppAlertsEnabled: bool | None = None
    whatsappSender: str | None = Field(default=None, max_length=64)
    whatsappPhoneId: str | None = Field(default=None, max_length=64)
    whatsappAccessToken: str | None = Field(default=None, max_length=512)
    smsSenderId: str | None = Field(default=None, max_length=64)
    smsGatewayUrl: str | None = Field(default=None, max_length=300)
    smsApiKey: str | None = Field(default=None, max_length=512)
    smtpSenderEmail: str | None = Field(default=None, max_length=160)
    smtpHost: str | None = Field(default=None, max_length=160)
    smtpPort: str | None = Field(default=None, max_length=16)
    smtpPassword: str | None = Field(default=None, max_length=512)


class CommTestIn(BaseModel):
    channel: Literal["WHATSAPP", "SMS", "EMAIL", "IN_APP"] = "WHATSAPP"
    recipient: str = Field(min_length=1, max_length=160)
    message: str | None = Field(default=None, max_length=500)
    storeSlug: str = Field(default="platform", max_length=80)


@router.get("/communications")
async def get_admin_communications() -> dict[str, Any]:
    state = _load_comm_state()
    logs = state["logs"]
    return {"config": state["config"], "logs": logs, "stats": _compute_comm_stats(logs)}


@router.patch("/communications/config")
async def patch_admin_communications_config(payload: CommConfigPatchIn) -> dict[str, Any]:
    state = _load_comm_state()
    cfg = state["config"]
    for field_name in (
        "whatsappEnabled",
        "smsEnabled",
        "emailSmtpEnabled",
        "inAppAlertsEnabled",
        "whatsappSender",
        "whatsappPhoneId",
        "smsSenderId",
        "smsGatewayUrl",
        "smtpSenderEmail",
        "smtpHost",
        "smtpPort",
    ):
        val = getattr(payload, field_name)
        if val is not None:
            cfg[field_name] = val.strip() if isinstance(val, str) else val

    if payload.whatsappAccessToken and payload.whatsappAccessToken.strip():
        cfg["whatsappTokenConfigured"] = True
        cfg["whatsappTokenMask"] = _mask_secret(payload.whatsappAccessToken)
    if payload.smsApiKey and payload.smsApiKey.strip():
        cfg["smsApiKeyConfigured"] = True
        cfg["smsApiKeyMask"] = _mask_secret(payload.smsApiKey)
    if payload.smtpPassword and payload.smtpPassword.strip():
        cfg["smtpPasswordConfigured"] = True
        cfg["smtpPasswordMask"] = _mask_secret(payload.smtpPassword)
    cfg["updatedAt"] = _now_iso()

    _write_json(_ops_dir() / "communications.json", state)
    logs = state["logs"]
    return {"config": cfg, "logs": logs, "stats": _compute_comm_stats(logs)}


@router.post("/communications/test")
async def send_admin_communications_test(payload: CommTestIn) -> dict[str, Any]:
    state = _load_comm_state()
    cfg = state["config"]
    slug = (payload.storeSlug or "platform").strip() or "platform"
    is_platform = slug == "platform"
    sender_map = {
        "WHATSAPP": cfg.get("whatsappSender") or "+967777120340",
        "SMS": cfg.get("smsSenderId") or "SPMP-YE",
        "EMAIL": cfg.get("smtpSenderEmail") or "noreply@spareparts-ye.online",
        "IN_APP": "SPMP Platform",
    }
    entry = {
        "id": f"comm-{uuid4().hex[:12]}",
        "scopeType": "PLATFORM" if is_platform else "STORE",
        "storeSlug": slug,
        "storeNameAr": "المنصة الرئيسية" if is_platform else slug,
        "channel": payload.channel,
        "recipient": payload.recipient.strip(),
        "senderLabel": str(sender_map[payload.channel]),
        "titleAr": (payload.message or "رسالة اختبار من بوابة التواصل").strip(),
        "titleEn": (payload.message or "Platform communications gateway test message").strip(),
        "eventCode": "ADMIN_GATEWAY_TEST",
        "status": "SIMULATED",
        "createdAt": _now_iso(),
    }
    state["logs"] = [entry, *state["logs"]][:200]
    _write_json(_ops_dir() / "communications.json", state)
    return {"logs": state["logs"], "stats": _compute_comm_stats(state["logs"])}


@router.post("/communications/logs/{log_id}/retry")
async def retry_admin_communication_log(log_id: str) -> dict[str, Any]:
    state = _load_comm_state()
    found = False
    for item in state["logs"]:
        if item.get("id") == log_id:
            item["status"] = "DELIVERED"
            found = True
            break
    if not found:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Communication log entry not found")
    _write_json(_ops_dir() / "communications.json", state)
    return {"logs": state["logs"], "stats": _compute_comm_stats(state["logs"])}


# ---------------------------------------------------------------------------
# Backups & Recovery Panel
# ---------------------------------------------------------------------------

def _refresh_backup_meta(entry: dict[str, Any]) -> dict[str, Any]:
    now = datetime.now(UTC)
    expires_dt = _parse_iso(entry.get("expiresAt"))
    remaining = expires_dt - now
    is_expired = remaining.total_seconds() <= 0
    if is_expired:
        rem_ar = "منتهية الصلاحية"
        rem_en = "Expired"
    else:
        days = int(remaining.total_seconds() // 86400)
        hours = int((remaining.total_seconds() % 86400) // 3600)
        if days >= 1:
            rem_ar = f"متبقي {days} يوم و {hours} ساعة"
            rem_en = f"{days}d {hours}h left"
        else:
            rem_ar = f"متبقي {max(1, hours)} ساعة"
            rem_en = f"{max(1, hours)}h left"
    return {**entry, "isExpired": is_expired, "remainingLabelAr": rem_ar, "remainingLabelEn": rem_en}


def _load_backup_manifest() -> list[dict[str, Any]]:
    raw = _read_json(_backups_dir() / "manifest.json", [])
    if not isinstance(raw, list):
        return []
    return [_refresh_backup_meta(item) for item in raw if isinstance(item, dict)]


def _save_backup_manifest(entries: list[dict[str, Any]]) -> None:
    _write_json(_backups_dir() / "manifest.json", entries)


def _compute_backup_telemetry(backups: list[dict[str, Any]]) -> dict[str, Any]:
    usage = shutil.disk_usage(_backups_dir())
    total_bytes = sum(int(b.get("sizeBytes") or 0) for b in backups)
    daily = next((b["createdAt"] for b in backups if b.get("kind") == "DAILY"), None)
    weekly = next((b["createdAt"] for b in backups if b.get("kind") == "WEEKLY"), None)
    undownloaded = [b for b in backups if not b.get("downloadedLocally")]
    fallback_iso = _now_iso()
    return {
        "scheduleAr": "يومي + أسبوعي (الأحد)",
        "scheduleEn": "Daily + Weekly (Sunday)",
        "lastDailyAt": daily or (backups[0]["createdAt"] if backups else fallback_iso),
        "lastWeeklyAt": weekly or (backups[0]["createdAt"] if backups else fallback_iso),
        "totalBytes": total_bytes,
        "totalFiles": len(backups),
        "maxFiles": _MAX_BACKUP_FILES,
        "freeServerGb": round(usage.free / (1024**3), 1),
        "totalServerGb": round(usage.total / (1024**3), 1),
        "undownloadedCount": len(undownloaded),
        "recommendedBackupId": undownloaded[0]["id"] if undownloaded else (backups[0]["id"] if backups else None),
    }


def _create_backup_entry(
    *,
    kind: Literal["DAILY", "WEEKLY", "MANUAL", "PRE_RESTORE"],
    note: str,
    created_by: str,
    client_snapshot: dict[str, Any] | None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    now = datetime.now(UTC)
    backup_id = f"bak-{now.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:6]}"
    filename = f"spmp-backup-{kind.lower()}-{now.strftime('%Y%m%d-%H%M%S')}.json"
    archive_payload = {
        "backupId": backup_id,
        "kind": kind,
        "note": note,
        "createdAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "createdBy": created_by,
        "clientStateSnapshot": client_snapshot,
    }
    raw_bytes = json.dumps(archive_payload, ensure_ascii=False, indent=2).encode("utf-8")
    digest = hashlib.sha256(raw_bytes).hexdigest()
    (_backups_dir() / f"{backup_id}.json").write_bytes(raw_bytes)

    entry = _refresh_backup_meta(
        {
            "id": backup_id,
            "filename": filename,
            "kind": kind,
            "status": "COMPLETED",
            "note": note,
            "sizeBytes": len(raw_bytes),
            "sha256": digest,
            "createdAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "expiresAt": (now + timedelta(days=_BACKUP_RETENTION_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "downloadedLocally": False,
            "downloadedAt": None,
            "createdBy": created_by,
        }
    )
    entries = [entry, *_load_backup_manifest()][:_MAX_BACKUP_FILES]
    _save_backup_manifest(entries)
    return entries, _compute_backup_telemetry(entries)


class BackupCreateIn(BaseModel):
    kind: Literal["DAILY", "WEEKLY", "MANUAL"] = "MANUAL"
    note: str | None = Field(default=None, max_length=300)
    clientStateSnapshot: dict[str, Any] | None = None


class BackupRestoreIn(BaseModel):
    currentClientState: dict[str, Any] | None = None


@router.get("/backups")
async def list_admin_backups() -> dict[str, Any]:
    backups = _load_backup_manifest()
    return {"backups": backups, "telemetry": _compute_backup_telemetry(backups)}


@router.post("/backups")
async def create_admin_backup(
    payload: BackupCreateIn,
    auth: Annotated[AuthVerifyOut, Depends(require_admin_token)],
) -> dict[str, Any]:
    note = (payload.note or f"{payload.kind} platform snapshot").strip()
    backups, telemetry = _create_backup_entry(
        kind=payload.kind,
        note=note,
        created_by=auth.actor_id,
        client_snapshot=payload.clientStateSnapshot,
    )
    return {"backups": backups, "telemetry": telemetry}


@router.get("/backups/{backup_id}/download")
async def download_admin_backup(backup_id: str) -> Response:
    if not _SAFE_ID_RE.fullmatch(backup_id):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid backup id")
    archive_path = _backups_dir() / f"{backup_id}.json"
    if not archive_path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Backup archive not found")

    entries = _load_backup_manifest()
    filename = f"{backup_id}.json"
    now_iso = _now_iso()
    for item in entries:
        if item.get("id") == backup_id:
            item["downloadedLocally"] = True
            item["downloadedAt"] = now_iso
            filename = str(item.get("filename") or filename)
            break
    _save_backup_manifest(entries)
    content = archive_path.read_bytes()
    return Response(
        content=content,
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/backups/{backup_id}/restore")
async def restore_admin_backup(
    backup_id: str,
    payload: BackupRestoreIn,
    auth: Annotated[AuthVerifyOut, Depends(require_admin_token)],
) -> dict[str, Any]:
    if not _SAFE_ID_RE.fullmatch(backup_id):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid backup id")
    archive_path = _backups_dir() / f"{backup_id}.json"
    if not archive_path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Backup archive not found")

    target_archive = _read_json(archive_path, {})
    restored_client_state = (
        target_archive.get("clientStateSnapshot") if isinstance(target_archive, dict) else None
    )
    backups, telemetry = _create_backup_entry(
        kind="PRE_RESTORE",
        note=f"Automatic safety snapshot before restoring {backup_id}",
        created_by=auth.actor_id,
        client_snapshot=payload.currentClientState,
    )
    return {
        "backups": backups,
        "telemetry": telemetry,
        "restoredClientState": restored_client_state,
    }


@router.post("/backups/purge-expired")
async def purge_expired_admin_backups() -> dict[str, Any]:
    entries = _load_backup_manifest()
    kept: list[dict[str, Any]] = []
    purged = 0
    for item in entries:
        if item.get("isExpired"):
            purged += 1
            bid = str(item.get("id") or "")
            if _SAFE_ID_RE.fullmatch(bid):
                archive_path = _backups_dir() / f"{bid}.json"
                if archive_path.is_file():
                    archive_path.unlink()
        else:
            kept.append(item)
    _save_backup_manifest(kept)
    return {"purgedCount": purged, "backups": kept, "telemetry": _compute_backup_telemetry(kept)}
