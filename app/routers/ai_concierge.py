import base64
import io
import json
import os
import re
import secrets
import urllib.request
import wave
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.main import settings
from app.routers.identity_and_profiles import (
    _extract_raw_token,
    _lookup_session_user,
    _session_factory,
)

router = APIRouter()

_ACCENT_STYLES: dict[str, dict[str, str]] = {
    "msa": {
        "chat_hint": "Use warm, clear, modern Arabic (فصحى معاصرة ودودة) when replying in Arabic.",
        "tts_style": "Speak the following text in a warm, natural, clear Modern Standard Arabic concierge voice:",
        "greeting_ar": "أهلاً بك! أنا المساعد الذكي والمعلم التفاعلي لمنصة **SpareParts-YE** لقطع الغيار.",
    },
    "ye-sanaani": {
        "chat_hint": "Naturally weave in light, warm, business-appropriate Sana'ani Yemeni phrasing (حياك الله، أبشر، تمام، مافيش مشكلة) while keeping part-number and fitment guidance clear.",
        "tts_style": "Speak the following text naturally in a warm, friendly Yemeni Sana'ani Arabic tone (اللهجة الصنعانية الودودة):",
        "greeting_ar": "حياك الله يا غالي! أبشر، أنا معك في المساعد الذكي والمعلم التفاعلي لمنصة **SpareParts-YE**.",
    },
    "ye-adeni": {
        "chat_hint": "Naturally weave in light, friendly, business-appropriate Adeni Yemeni phrasing (أهلاً بك، ولا يهمك، عال العال، حاضر) while keeping parts guidance clear.",
        "tts_style": "Speak the following text naturally in a warm, breezy, friendly Yemeni Adeni Arabic tone (اللهجة العدنية اللطيفة):",
        "greeting_ar": "أهلاً بك ولا يهمك! أنا معك في المساعد الذكي والمعلم لمنصة **SpareParts-YE**، أمورك عال العال.",
    },
    "ye-hadhrami": {
        "chat_hint": "Naturally weave in light, warm, courteous Hadhrami Yemeni phrasing (حياك الله، على راسي، أبشر بالخير، طيب) while keeping parts guidance clear.",
        "tts_style": "Speak the following text naturally in a warm, courteous, calm Yemeni Hadhrami Arabic tone (اللهجة الحضرمية الهادئة):",
        "greeting_ar": "حياك الله وعلى راسي! أبشر بالخير، أنا المساعد الذكي والمعلم لمنصة **SpareParts-YE**.",
    },
    "ye-taizzi": {
        "chat_hint": "Naturally weave in light, approachable, business-appropriate Ta'izzi Yemeni phrasing (أهلاً وسهلاً، تمام، من عيوني، خطوة بخطوة) while keeping parts guidance clear.",
        "tts_style": "Speak the following text naturally in a warm, clear, approachable Yemeni Ta'izzi Arabic tone (اللهجة التعزية الواضحة):",
        "greeting_ar": "أهلاً وسهلاً ومن عيوني! أنا المساعد الذكي والمعلم لمنصة **SpareParts-YE**، نساعدك خطوة بخطوة.",
    },
}

_SUBAGENTS: dict[str, dict[str, str]] = {
    "teacher_ai": {"id": "teacher_ai", "labelAr": "المعلم الذكي", "labelEn": "Teacher AI"},
    "vin_oem_lookup": {"id": "vin_oem_lookup", "labelAr": "البحث بالشاصي و OEM", "labelEn": "VIN / OEM Lookup"},
    "multi_store_rfq": {"id": "multi_store_rfq", "labelAr": "طلبات التسعيرة RFQ", "labelEn": "Multi-Store RFQ"},
    "inventory_warehouse": {"id": "inventory_warehouse", "labelAr": "المخزون والفروع", "labelEn": "Inventory & Warehouses"},
    "fitment_caveat": {"id": "fitment_caveat", "labelAr": "التوافق والسلامة", "labelEn": "Fitment Caveat"},
}

_SCREEN_LABELS: dict[str, tuple[str, str]] = {
    "landing": ("الصفحة الرئيسية", "Home"),
    "marketplace": ("السوق الشامل", "Marketplace"),
    "storefront": ("واجهة المتجر", "Storefront"),
    "hub": ("بوابة المتجر", "Store Hub"),
    "portal": ("بوابة الورش والعملاء", "Client Portal"),
    "workspace": ("مساحة عمل المتجر ERP", "Store ERP Workspace"),
    "admin": ("إدارة المنصة", "Platform Console"),
    "global_login": ("تسجيل الدخول", "Sign In"),
    "store_login": ("دخول المتجر", "Store Login"),
}

_TEACHER_RE = re.compile(
    r"(?:علمني|علّمني|شرح|اشرح|كيف\s+أ|كيف\s+ا|خطوة\s+بخطوة|خطوات|دليل|تعلّم|تعلم|معلم|المعلم|تدريب|استيراد|معرض\s+الصور|فيديو|5\s*ميجا|15\s*ثان|مساحة\s+العمل|تسجيل\s+متجر|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل|teach|walkthrough|how\s+do\s+i|how\s+to|step[- ]?by[- ]?step|guide\s+me|tutorial|onboard|import|gallery|video|5\s*mb|15s|workspace|webhook|hmac|custom\s+domain|dns|isolation|unlink)",
    re.I,
)


def _strip_md(text: str) -> str:
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text or "")
    cleaned = re.sub(r"[*_`#]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()[:950]


def _pcm_to_wav(pcm: bytes, sample_rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return buf.getvalue()


def _extract_host_slug(request: Request, hint_slug: str | None = None) -> str:
    if hint_slug and re.match(r"^[a-z0-9][a-z0-9-]{1,62}$", hint_slug.strip().lower()):
        return hint_slug.strip().lower()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(":")[0].lower()
    if host.endswith(".spareparts-ye.online"):
        sub = host[: -len(".spareparts-ye.online")].strip(".")
        if sub and sub not in ("www", "api"):
            return sub
    return "default"


async def _resolve_context_envelope(
    request: Request,
    *,
    active_screen: str = "landing",
    store_slug: str | None = None,
    locale: str = "ar",
    accent: str = "ye-sanaani",
    currency: str = "YER",
) -> dict[str, Any]:
    lang = "en" if locale == "en" else "ar"
    norm_accent = accent if accent in _ACCENT_STYLES else "ye-sanaani"
    ws_slug = _extract_host_slug(request, store_slug)
    ws_label = "SpareParts-YE" if ws_slug == "default" else ws_slug
    screen_key = (active_screen or "landing").strip().lower()
    screen_ar, screen_en = _SCREEN_LABELS.get(screen_key, (screen_key or "الرئيسية", screen_key or "Home"))

    raw_token = _extract_raw_token(
        request.headers.get("authorization"),
        request.headers.get("x-api-key"),
    ) or request.cookies.get("spmp_session") or ""

    actor_type = "visitor"
    user_id: str | None = None
    display_name = "زائر" if lang == "ar" else "Visitor"
    role_ar, role_en = "زائر", "Visitor"
    raw_role = "VISITOR"
    allowed_subagents = ["teacher_ai", "vin_oem_lookup", "fitment_caveat"]
    can_draft = False
    privacy_scope = "public_only"

    # 1. Server-verified DB session lookup (never trust client-supplied RBAC)
    user_row: dict[str, Any] | None = None
    if raw_token:
        try:
            factory = _session_factory(request)
            user_row = await _lookup_session_user(factory, raw_token)
        except Exception:
            user_row = None

    if user_row:
        p_role = str(user_row.get("platform_role") or "").strip().lower()
        user_id = str(user_row.get("user_id") or "")
        display_name = str(user_row.get("full_name") or user_row.get("username") or "مستخدم")
        raw_role = p_role.upper() or "MEMBER"
        if p_role in ("super_admin", "platform_admin", "owner", "admin"):
            actor_type = "platform_super_admin"
            role_ar, role_en = "مشرف المنصة", "Super Admin"
            allowed_subagents = list(_SUBAGENTS.keys())
            can_draft = True
            privacy_scope = "platform_admin"
        elif p_role in ("store_owner", "store_admin", "manager"):
            actor_type = "workspace_admin"
            role_ar, role_en = "مدير المتجر", "Store Admin"
            allowed_subagents = list(_SUBAGENTS.keys())
            can_draft = True
            privacy_scope = "workspace_scoped"
        elif p_role in ("client", "workshop", "buyer", "customer"):
            actor_type = "client"
            role_ar, role_en = "ورشة / عميل", "Client"
            allowed_subagents = ["teacher_ai", "vin_oem_lookup", "multi_store_rfq", "fitment_caveat"]
            can_draft = True
            privacy_scope = "client_self_only"
        else:
            actor_type = "workspace_member"
            role_ar, role_en = "موظف متجر", "Store Operator"
            allowed_subagents = list(_SUBAGENTS.keys())
            can_draft = True
            privacy_scope = "workspace_scoped"
    elif raw_token and settings.api_admin_token and secrets.compare_digest(raw_token, settings.api_admin_token):
        actor_type = "platform_super_admin"
        user_id = "platform-admin-token"
        display_name = "مشرف المنصة"
        role_ar, role_en = "مشرف المنصة", "Super Admin"
        raw_role = "PLATFORM_SUPER_ADMIN"
        allowed_subagents = list(_SUBAGENTS.keys())
        can_draft = True
        privacy_scope = "platform_admin"
    elif raw_token and settings.api_write_token and secrets.compare_digest(raw_token, settings.api_write_token):
        actor_type = "workspace_member"
        user_id = "store-operator-token"
        display_name = "مشغّل المتجر"
        role_ar, role_en = "مشغّل متجر", "Store Operator"
        raw_role = "STORE_OPERATOR"
        allowed_subagents = list(_SUBAGENTS.keys())
        can_draft = True
        privacy_scope = "workspace_scoped"

    return {
        "platformId": "spareparts-ye",
        "actorType": actor_type,
        "userId": user_id,
        "displayName": display_name,
        "displayRoleAr": role_ar,
        "displayRoleEn": role_en,
        "rawRole": raw_role,
        "locale": lang,
        "dialect": norm_accent,
        "workspaceSlug": ws_slug,
        "workspaceLabel": ws_label,
        "activeRoute": f"/{screen_key}",
        "activeScreen": screen_key,
        "activeScreenLabelAr": screen_ar,
        "activeScreenLabelEn": screen_en,
        "currency": (currency or "YER").upper()[:8],
        "units": ["قطعة", "طقم", "كرتون"],
        "allowedSubagents": allowed_subagents,
        "canDraft": can_draft,
        "privacyScope": privacy_scope,
        "badgeAr": f"{role_ar} · {ws_label} · {screen_ar}",
        "badgeEn": f"{role_en} · {ws_label} · {screen_en}",
        "serverVerified": True,
    }


def _classify_subagent(message: str, envelope: dict[str, Any], explicit: str | None = None) -> str:
    allowed = set(envelope.get("allowedSubagents") or ["teacher_ai"])
    if explicit and explicit in allowed:
        return explicit
    lower = (message or "").lower()
    if _TEACHER_RE.search(message or ""):
        return "teacher_ai"
    if any(k in lower for k in ("fitment", "compatible", "compatibility", "safety", "توافق", "تطابق", "سلامة", "ضمان")):
        return "fitment_caveat" if "fitment_caveat" in allowed else "teacher_ai"
    if any(k in lower for k in ("vin", "chassis", "oem", "part number", "شاصي", "أصل", "رقم القطع")):
        return "vin_oem_lookup" if "vin_oem_lookup" in allowed else "teacher_ai"
    if any(k in lower for k in ("rfq", "quote", "multi-store", "تسعير", "عرض سعر", "مقارنة المتاجر")):
        return "multi_store_rfq" if "multi_store_rfq" in allowed else "teacher_ai"
    if any(k in lower for k in ("warehouse", "branch", "stock", "inventory", "sku", "مستودع", "فرع", "مخزون", "رف", "جرد")):
        return "inventory_warehouse" if "inventory_warehouse" in allowed else "teacher_ai"
    return "teacher_ai"


def _grounded_chips(envelope: dict[str, Any], accent: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    actor = envelope["actorType"]
    screen = envelope["activeScreen"]

    if actor in ("workspace_admin", "workspace_member", "platform_super_admin"):
        followups = [
            {
                "labelAr": "مقارنة مخزون الفروع والمستودعات",
                "labelEn": "Multi-branch stock check",
                "promptAr": "علّمني كيف أقارن مخزون القطع بين الفروع والمستودعات وأتحقق من رقم OEM.",
                "promptEn": "Teach me how to compare multi-branch stock and verify OEM part numbers.",
                "subagent": "inventory_warehouse",
            },
            {
                "labelAr": "رفع صور القطعة وفيديو 5MB/15s",
                "labelEn": "Part gallery & 15s video",
                "promptAr": "علّمني خطوة بخطوة استيراد القطع وإضافة معرض الصور وفيديو 5 ميجا / 15 ثانية HD.",
                "promptEn": "Walk me step by step through importing parts and adding photo galleries + 5 MB / 15s HD videos.",
                "subagent": "teacher_ai",
            },
            {
                "labelAr": "فحص التوافق قبل اعتماد التسعيرة",
                "labelEn": "Fitment caveat check",
                "promptAr": "ما هي خطوات التحقق من التوافق ورقم الشاصي قبل الرد على طلب التسعيرة (RFQ)؟",
                "promptEn": "What fitment & VIN checks should we confirm before submitting an RFQ quote?",
                "subagent": "fitment_caveat",
            },
        ]
        actions = [
            {"id": "sp_open_ws", "kind": "open_screen", "labelAr": "فتح مساحة عمل المتجر", "labelEn": "Open Store ERP", "targetShell": "workspace"},
            {"id": "sp_open_mkt", "kind": "open_screen", "labelAr": "فتح السوق والـ RFQ", "labelEn": "Open Marketplace", "targetShell": "marketplace"},
            {"id": "sp_next_media", "kind": "next_step", "labelAr": "الخطوة التالية: صور وفيديو 15s", "labelEn": "Next step: Part media", "promptAr": "علّمني خطوة بخطوة رفع صور القطع وفيديو 5 ميجا / 15 ثانية HD.", "promptEn": "Teach me step by step how to upload part galleries and 5 MB / 15s HD videos."},
        ]
        return followups, actions

    if actor == "client" or screen == "portal":
        followups = [
            {
                "labelAr": "البحث برقم الشاصي و OEM",
                "labelEn": "VIN & OEM lookup",
                "promptAr": "علّمني كيف أبحث برقم الشاصي (VIN) وأتحقق من تطابق القطعة عبر الصور والرقم.",
                "promptEn": "Guide me through VIN/OEM lookup and part-number gallery verification.",
                "subagent": "vin_oem_lookup",
            },
            {
                "labelAr": "تجهيز طلب تسعيرة متعدد المتاجر",
                "labelEn": "Draft multi-store RFQ",
                "promptAr": "جهّز لي خطوات طلب تسعيرة (RFQ) من عدة متاجر مع تنبيه التوافق قبل الإرسال.",
                "promptEn": "Help me draft a multi-store RFQ with explicit fitment caveats before submitting.",
                "subagent": "multi_store_rfq",
            },
            {
                "labelAr": "متابعة طلباتي والمرتجعات RMA",
                "labelEn": "Orders & RMA returns",
                "promptAr": "كيف أتابع طلباتي وفواتيري وأرفع طلب إرجاع (RMA) داخل بوابة الورش والعملاء؟",
                "promptEn": "How do I track orders, invoices, and RMA returns in the Client Portal?",
                "subagent": "teacher_ai",
            },
        ]
        actions = [
            {"id": "sp_cli_portal", "kind": "open_screen", "labelAr": "فتح بوابة العملاء", "labelEn": "Open Client Portal", "targetShell": "portal"},
            {"id": "sp_cli_mkt", "kind": "open_screen", "labelAr": "تصفح السوق و VIN", "labelEn": "Open Marketplace", "targetShell": "marketplace"},
            {"id": "sp_cli_next", "kind": "next_step", "labelAr": "الخطوة التالية: التحقق من التوافق", "labelEn": "Next step: Fitment check", "promptAr": "أعطني قائمة التحقق من تطابق رقم الشاصي وصور القطعة قبل إتمام الطلب.", "promptEn": "Give me the VIN and part-gallery fitment verification checklist before checkout."},
        ]
        return followups, actions

    # Visitor
    followups = [
        {
            "labelAr": "جولة المعلم الذكي خطوة بخطوة",
            "labelEn": "Teacher AI walkthrough",
            "promptAr": "علّمني خطوة بخطوة كيف أستخدم SpareParts-YE للبحث برقم الشاصي أو تسجيل متجر قطع غيار.",
            "promptEn": "Walk me step by step through VIN lookup, multi-store RFQs, or onboarding a spare parts store.",
            "subagent": "teacher_ai",
        },
        {
            "labelAr": "التحقق من رقم القطعة والتوافق",
            "labelEn": "OEM & fitment caveat",
            "promptAr": "كيف أتحقق من رقم القطعة (OEM) والصور وتوافقها مع سيارتي قبل الشراء؟",
            "promptEn": "How do I verify OEM part numbers, gallery photos, and vehicle fitment before checkout?",
            "subagent": "fitment_caveat",
        },
        (
            {
                "labelAr": "تحدث باللهجة الصنعانية",
                "labelEn": "Switch to Yemeni Arabic",
                "promptAr": "كلّمني باللهجة الصنعانية واشرح لي كيف أطلب تسعيرة من عدة متاجر لقطع الغيار.",
                "promptEn": "Explain multi-store RFQ quotes in Yemeni Sana'ani Arabic.",
                "accentSwitch": "ye-sanaani",
                "subagent": "teacher_ai",
            }
            if accent == "msa"
            else {
                "labelAr": "تسجيل متجر ورفع صور 15s",
                "labelEn": "Store setup & 15s media",
                "promptAr": "علّمني كيف أسجل متجر قطع غيار وأرفع كتالوج القطع والصور وفيديو 5MB/15s.",
                "promptEn": "Teach me how to onboard a store and upload part catalogs with 5 MB / 15s HD videos.",
                "subagent": "teacher_ai",
            }
        ),
    ]
    actions = [
        {"id": "sp_vis_mkt", "kind": "open_screen", "labelAr": "فتح سوق قطع الغيار", "labelEn": "Open Marketplace", "targetShell": "marketplace"},
        {"id": "sp_vis_next", "kind": "next_step", "labelAr": "الخطوة التالية: فحص رقم الشاصي", "labelEn": "Next step: VIN lookup", "promptAr": "علّمني خطوة بخطوة فحص رقم الشاصي ومقارنة الأصلي بالتجاري.", "promptEn": "Teach me step by step how to verify VIN and compare OEM vs. aftermarket."},
    ]
    return followups, actions


_WRITE_GATE_RULES: list[tuple[str, re.Pattern[str], str, str, str]] = [
    (
        "submit_rfq",
        re.compile(
            r"(?:أرسل|ارسل|أنشئ|انشئ|قدّم|قدم|اعمل)\s+(?:طلب\s+)?(?:تسعير(?:ة|ه)?|rfq)|(?:submit|create|send|post)\s+(?:an?\s+)?rfq",
            re.I,
        ),
        "بوابة تأكيد طلب التسعيرة (RFQ)",
        "RFQ Submission Confirmation Gate",
        "marketplace",
    ),
    (
        "update_stock",
        re.compile(
            r"(?:عدّل|عدل|حدّث|حدث|أضف|اضف|غيّر|غير)\s+(?:المخزون|الكمية|كمية|القطعة|قطعة)|(?:update|adjust|modify|set)\s+(?:the\s+)?(?:stock|inventory|qty|quantity)|add\s+(?:a\s+)?part",
            re.I,
        ),
        "بوابة تأكيد تعديل المخزون والقطع",
        "Inventory & Stock Update Confirmation Gate",
        "workspace",
    ),
    (
        "draft_invoice_or_order",
        re.compile(
            r"(?:أصدر|اصدر|أنشئ|انشئ|سجّل|سجل|رحّل|رحل|أكد|اكد)\s+(?:فاتورة|فاتوره|طلب|قيد|دفعة|دفعه)|(?:issue|create|draft|confirm|post)\s+(?:an?\s+)?(?:invoice|order|journal|payment)",
            re.I,
        ),
        "بوابة تأكيد الطلبات والفواتير والقيود",
        "Order / Invoice / Ledger Confirmation Gate",
        "workspace",
    ),
    (
        "mutate_webhook_or_domain",
        re.compile(
            r"(?:اربط|فك\s*ربط)\s+(?:نطاق|دومين)|(?:احذف|دور|دوّر|أنشئ|انشئ)\s+(?:ويب\s*هوك|مفتاح)|(?:link|unlink)\s+(?:custom\s+)?domain|(?:delete|rotate|create)\s+(?:a\s+)?webhook",
            re.I,
        ),
        "بوابة تأكيد النطاق المخصص والويب هوك",
        "Custom Domain / Webhook Confirmation Gate",
        "workspace",
    ),
]


def _detect_confirmation_gate(
    message: str,
    is_ar: bool,
    envelope: dict[str, Any],
) -> dict[str, Any] | None:
    text = (message or "").strip()
    if not text:
        return None
    ws = envelope.get("workspaceLabel") or "SpareParts-YE"
    role_label = envelope.get("displayRoleAr") if is_ar else envelope.get("displayRoleEn")
    for intent, pattern, title_ar, title_en, target_shell in _WRITE_GATE_RULES:
        if pattern.search(text):
            return {
                "required": True,
                "intent": intent,
                "titleAr": title_ar,
                "titleEn": title_en,
                "summaryAr": f"تم رصد أمر كتابة/تشغيل داخل ({ws}): «{text[:180]}». لن يتم إرسال RFQ أو تعديل المخزون أو ترحيل أي فاتورة تلقائياً قبل تأكيدك الصريح والتحقق من رقم الشاصي (VIN) و OEM.",
                "summaryEn": f"Detected write/operational command in ({ws}): \"{text[:180]}\". No RFQ, stock update, or invoice mutation will be committed without your explicit confirmation and VIN/OEM check.",
                "targetShell": target_shell,
                "safetyTier": "confirmation_required",
                "fields": [
                    {"labelAr": "الأمر المستخرج", "labelEn": "Extracted Intent", "value": intent},
                    {"labelAr": "المتجر / مساحة العمل", "labelEn": "Store / Workspace", "value": ws},
                    {"labelAr": "الدور", "labelEn": "Role", "value": str(role_label or "Member")},
                ],
            }
    return None


def _build_teacher_or_domain_reply(
    user_text: str,
    is_ar: bool,
    accent: str,
    envelope: dict[str, Any],
    subagent: str,
    confirmation_gate: dict[str, Any] | None = None,
) -> dict[str, Any]:
    lower = (user_text or "").lower()
    is_ye = accent != "msa"
    opener_ar = "حياك الله يا غالي، نمشي فيها خطوة بخطوة:" if is_ye else "أهلاً بك، لنمشِ فيها معاً خطوة بخطوة:"
    followups, actions = _grounded_chips(envelope, accent)
    sub_meta = _SUBAGENTS.get(subagent, _SUBAGENTS["teacher_ai"])
    ws = envelope["workspaceLabel"]

    if any(k in lower for k in ("صور", "معرض", "فيديو", "5 ميجا", "15 ثان", "gallery", "video", "5 mb", "15s", "import", "استيراد")):
        reply = (
            f"{opener_ar}\n\n"
            f"**دليل المعلم الذكي — استيراد القطع ومعرض الصور وفيديو 5 MB / 15s ({ws}):**\n"
            "1. **استيراد الكتالوج (CSV):** من **مساحة عمل المتجر** ارفع ملف القطع بأرقام **OEM**، العلامة التجارية، والمستودع/الفرع.\n"
            "2. **التحقق بالصور المتعددة:** أضف صوراً واضحة لرقم القطعة المحفور، الملصق، وزوايا التركيب.\n"
            "3. **فيديو HD-first (5 ميجا / 15 ثانية):** أرفق مقطعاً مضغوطاً حتى **15 ثانية** لإظهار جودة القطعة الأصلية أو البديلة بوضوح.\n"
            "4. **مقارنة مخزون الفروع:** وزّع الكميات على المستودعات والرفوف لتظهر بدقة في السوق وعروض الـ RFQ.\n\n"
            "تحب نفتح **مساحة عمل المتجر** الآن أم ننتقل لقائمة **التحقق من التوافق (VIN/OEM)**؟"
            if is_ar
            else f"Let's walk through **Part Imports, Multi-Image Galleries & 5 MB / 15s HD Video** on **{ws}**:\n\n"
            "1. **CSV Catalog Import:** In **Store ERP Workspace**, import SKUs with **OEM numbers**, brand, grade, and branch/warehouse bin.\n"
            "2. **Part-Number Gallery Verification:** Upload sharp photos of stamped OEM codes, labels, and mounting points.\n"
            "3. **5 MB / 15s HD-First Video:** Attach a compressed 15-second clip so workshops inspect part quality before ordering.\n"
            "4. **Multi-Branch Stock Comparison:** Keep stock synced across warehouses for accurate marketplace & RFQ quoting.\n\n"
            "Want to open **Store ERP** now or review the **VIN/Fitment checklist** next?"
        )
        intent = "teacher_parts_media_import"
    elif subagent in ("vin_oem_lookup", "fitment_caveat") or any(k in lower for k in ("vin", "chassis", "oem", "fitment", "شاصي", "توافق", "تطابق")):
        reply = (
            f"{opener_ar}\n\n"
            "**فحص التوافق ورقم الشاصي (VIN / OEM) قبل إتمام الطلب أو الـ RFQ:**\n"
            "1. **مطابقة رقم الشاصي (17 خانة):** أدخل رقم الشاصي وموديل السيارة وسنة الصنع بدقة.\n"
            "2. **التحقق من رقم OEM ومعرض الصور:** قارن الرقم المحفور على القطعة وصور زوايا التركيب وفيديو **15 ثانية**.\n"
            "3. **الأصلي مقابل البديل (OEM vs. Aftermarket):** تأكّد من درجة القطعة وسياسة الضمان والاستبدال (RMA) لدى المتجر.\n\n"
            "*تنبيه التوافق والسلامة الإلزامي: لا يُعتمد الشراء أو إرسال مسودة RFQ تلقائياً — يُرجى دائماً تأكيد التوافق النهائي لرقم الشاصي (VIN) ورقم القطعة مع البائع أو فني ميكانيكي معتمد قبل التركيب.*"
            if is_ar
            else "Let's verify **VIN / OEM Compatibility** cleanly before checkout or drafting an RFQ:\n\n"
            "1. **17-Character VIN Check:** Match exact vehicle make, model year, engine trim, and VIN.\n"
            "2. **Part-Number & Gallery Verification:** Cross-check stamped OEM numbers, connector/mounting photos, and any **15s HD** clip.\n"
            "3. **OEM vs. Aftermarket & RMA:** Confirm grade, warranty, and core-return terms with the store.\n\n"
            "*Mandatory Fitment Caveat: Checkout and RFQ drafts are never auto-committed — always confirm final VIN and part-number fitment with the store or a certified mechanic before installation.*"
        )
        intent = "vin_oem_fitment_check"
    elif subagent == "multi_store_rfq" or any(k in lower for k in ("rfq", "quote", "تسعير", "عرض")):
        reply = (
            f"{opener_ar}\n\n"
            "**خطوات تجهيز طلب تسعيرة متعدد المتاجر (Multi-Store RFQ):**\n"
            "1. **تجهيز القائمة:** حدد القطع المطلوبة مع رقم الشاصي (VIN) والكمية ودرجة القطعة المفضلة (أصلي/تجاري).\n"
            "2. **إرفاق صورة القطعة:** أرفق صورة واضحة لتقليل أخطاء التطابق بين الموديلات.\n"
            "3. **مقارنة العروض وبوابة التأكيد:** قارن السعر والتوفر بين الفروع والمتاجر، ولا يُعتمد الطلب إلا بعد مراجعتك وتأكيدك الصريح.\n\n"
            "*تنبيه التوافق: راجع تطابق رقم الشاصي (VIN) ورقم OEM مع البائع قبل اعتماد أي عرض سعر.*"
            if is_ar
            else "Here is the step-by-step **Multi-Store RFQ** workflow:\n\n"
            "1. **Prepare Parts List:** Include exact VIN, quantities, and preferred grade (OEM / Aftermarket).\n"
            "2. **Attach Part Photo:** Include a clear photo of the old part or stamped number.\n"
            "3. **Compare Store Quotes & Confirm:** Compare price, branch stock, and delivery — nothing is committed until your explicit confirmation.\n\n"
            "*Fitment Caveat: Always verify VIN/OEM compatibility with the quoting store prior to checkout.*"
        )
        intent = "multi_store_rfq_guide"
    elif subagent == "inventory_warehouse":
        reply = (
            f"{opener_ar}\n\n"
            f"**إدارة المخزون ومقارنة الفروع ({ws}):**\n"
            "1. **تتبع متعدد الفروع والمستودعات:** قارن الكميات المتاحة في كل فرع وموقع الرف (Bin) قبل تلبية الطلب.\n"
            "2. **التكامل مع المحاسبة والـ RFQ:** كل حركة بيع أو شراء أو مرتجع (RMA) تُجهّز للمعاينة والتأكيد قبل الترحيل المالي.\n"
            "3. **العمل دون إنترنت:** العمليات المجدولة تُحفظ محلياً وتُزامن تلقائياً عند عودة الاتصال.\n\n"
            "هل تفتح **مساحة عمل المتجر** لمراجعة المخزون الآن؟"
            if is_ar
            else f"**Multi-Branch Inventory & Warehouse Guidance ({ws}):**\n\n"
            "1. **Cross-Branch Stock Comparison:** Compare live quantities across branches and shelf bins before fulfilling orders or RFQs.\n"
            "2. **Confirmation-Gated Accounting:** Sales, procurement, and RMA entries always pause for explicit review before posting.\n"
            "3. **Offline Resilience:** Queued store operations sync automatically when back online.\n\n"
            "Would you like to open **Store ERP Workspace** now?"
        )
        intent = "inventory_multi_branch_guide"
    else:
        if re.search(r"(?:webhook|hmac|custom\s+domain|dns|unlink|isolation|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل)", user_text or "", re.I):
            reply = (
                f"{opener_ar}\n\n"
                f"**دليل المعلم الذكي — الويب هوك والنطاق المخصص والعزل ({ws}):**\n"
                "1. **الويب هوك (Webhooks):** من **إعدادات المتجر ← الويب هوك** أضف رابط HTTPS عام (مع حظر localhost والشبكات الخاصة لحماية SSRF) واحفظ مفتاح التوقيع **HMAC-SHA256** (`X-Platform-Signature`) ثم اختبر التسليم وأعد المحاولة عند الحاجة.\n"
                "2. **ربط وفك ربط النطاق المخصص:** اربط نطاق متجرك وأضف سجلات `CNAME` / `A` و `TXT` (`_spmp-verify`) ثم اضغط **فحص DNS**، ويمكنك فك الربط بأمان مع حماية نطاقات `spareparts-ye.online` الأساسية.\n"
                "3. **العزل الصارم والتدقيق:** مفاتيح الويب هوك والنطاقات معزولة تماماً لمتجرك (محجوبة بـ `403 Forbidden` عن المدير العام للمنصة) وتُوثّق في سجل التدقيق.\n\n"
                "*ملاحظة: لا يتم تنفيذ أي تغيير تلقائياً من المحادثة.*"
                if is_ar
                else f"**Teacher AI Guide — Webhooks, Custom Domains & Isolation ({ws}):**\n\n"
                "1. **Workspace Webhooks:** In **Store Settings → Webhooks**, add a public HTTPS endpoint (SSRF guardrail blocks localhost & private IPs), copy the one-time **HMAC-SHA256** secret (`X-Platform-Signature`), and use **Test** / **Retry**.\n"
                "2. **Custom Domain Link / Unlink:** Link your hostname, add `CNAME` / `A` and `_spmp-verify` `TXT` records, click **Verify DNS**, and track `PENDING_DNS` → `VERIFIED` / `SSL_PENDING`. Primary `spareparts-ye.online` domains are protected from unlink.\n"
                "3. **Strict Isolation:** Super Admin receives `403 Forbidden` on store webhooks/secrets/domains, and every action is logged to the workspace audit trail.\n\n"
                "*Note: Guidance is read-only and never auto-commits mutations.*"
            )
            intent = "teacher_webhooks_domains_isolation"
        else:
            reply = (
                f"{opener_ar}\n\n"
                f"**خارطة المعلم الذكي في SpareParts-YE ({envelope['displayRoleAr']} · {ws}):**\n"
                "1. **البحث بالشاصي و OEM:** طابق رقم الشاصي (VIN) وصور القطعة قبل أي طلب.\n"
                "2. **طلبات التسعيرة متعددة المتاجر (RFQ):** قارن الأسعار وتوفر الفروع مع تنبيه التوافق الإلزامي.\n"
                "3. **إدارة المتجر (`<slug>`) والوسائط:** استورد الكتالوج وأضف معرض الصور وفيديو **5 MB / 15s HD** وراقب المخزون والمحاسبة بأمان.\n\n"
                "أي خطوة تحب نبدأ بها الآن؟"
                if is_ar
                else f"Welcome! Here is your **Teacher AI** roadmap on **SpareParts-YE** ({envelope['displayRoleEn']} · {ws}):\n\n"
                "1. **VIN / OEM Verification:** Match 17-char VIN, OEM codes, and part photos before ordering.\n"
                "2. **Multi-Store RFQ:** Compare branch availability & pricing with explicit fitment caveats.\n"
                "3. **Store Workspace (`<slug>`) & Media:** Import catalogs, manage photo galleries + **5 MB / 15s HD** videos, and run confirmation-gated ERP accounting.\n\n"
                "Which step would you like to tackle first?"
            )
            intent = "teacher_platform_overview"

    trace = {
        "intent": confirmation_gate["intent"] if confirmation_gate else intent,
        "subagent": subagent,
        "subagentLabelAr": sub_meta["labelAr"],
        "subagentLabelEn": sub_meta["labelEn"],
        "targetRouteOrModal": f"/{confirmation_gate['targetShell']}" if confirmation_gate else envelope["activeRoute"],
        "parameters": {"screen": envelope["activeScreen"], "fitmentCaveatRequired": True, "accent": accent, "confirmationRequired": bool(confirmation_gate)},
        "safetyTier": "confirmation_required" if confirmation_gate else ("guided_walkthrough" if subagent == "teacher_ai" else "read_only"),
        "identityScope": f"{envelope['displayRoleEn']} ({envelope['actorType']})",
        "workspaceScope": f"{envelope['workspaceLabel']} · {envelope['activeScreen']}",
    }
    return {
        "reply": reply,
        "speechFriendlyReply": _strip_md(reply),
        "subagent": subagent,
        "subagentLabelAr": sub_meta["labelAr"],
        "subagentLabelEn": sub_meta["labelEn"],
        "followUpChips": followups[:3],
        "actionChips": actions[:3],
        "executionTrace": trace,
        "confirmationGate": confirmation_gate,
        "contextEnvelope": envelope,
    }


@router.get("/api/ai/context")
async def spareparts_ai_context(
    request: Request,
    screen: str = "landing",
    storeSlug: str | None = None,
    lang: str = "ar",
    accent: str = "ye-sanaani",
    currency: str = "YER",
):
    envelope = await _resolve_context_envelope(
        request,
        active_screen=screen,
        store_slug=storeSlug,
        locale=lang,
        accent=accent,
        currency=currency,
    )
    followups, actions = _grounded_chips(envelope, envelope["dialect"])
    return {
        "success": True,
        "contextEnvelope": envelope,
        "subagents": [_SUBAGENTS[s] for s in envelope["allowedSubagents"] if s in _SUBAGENTS],
        "followUpChips": followups[:3],
        "actionChips": actions[:3],
    }


@router.post("/api/ai/concierge-chat")
async def spareparts_concierge_chat(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    raw_history = body.get("history") if isinstance(body.get("history"), list) else []
    message = str(body.get("message") or "").strip()[:2500]
    ui_lang = "en" if body.get("uiLang") == "en" else "ar"
    accent = str(body.get("voiceAccent") or "ye-sanaani")
    if accent not in _ACCENT_STYLES:
        accent = "ye-sanaani"
    slang_hint = str(body.get("slangHint") or "").strip()[:400]
    teacher_mode = bool(body.get("teacherMode")) or body.get("subagent") == "teacher_ai"
    requested_sub = str(body.get("subagent") or "").strip() or None

    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in message)
    has_en = any("a" <= c.lower() <= "z" for c in message)
    is_ar = True if has_ar else (False if has_en else ui_lang == "ar")

    envelope = await _resolve_context_envelope(
        request,
        active_screen=str(body.get("activeScreen") or "landing"),
        store_slug=str(body.get("storeSlug") or "") or None,
        locale="ar" if is_ar else "en",
        accent=accent,
        currency=str(body.get("currency") or "YER"),
    )

    active_sub = _classify_subagent(message, envelope, "teacher_ai" if teacher_mode else requested_sub)
    sub_meta = _SUBAGENTS.get(active_sub, _SUBAGENTS["teacher_ai"])
    followups, actions = _grounded_chips(envelope, accent)
    confirmation_gate = _detect_confirmation_gate(message, is_ar, envelope)

    # Privacy / RBAC gate for internal store ERP mutations by visitors
    if re.search(r"(?:رحّل|ترحيل|احذف|تعديل\s+قيد|post\s+journal|delete\s+part|approve\s+journal)", message, re.I) and not envelope["canDraft"]:
        reply = (
            f"هذا الإجراء يتطلب تسجيل الدخول كمشغّل متجر داخل **{envelope['workspaceLabel']}**. كـ **زائر** أستطيع إرشادك عبر **المعلم الذكي** حول البحث برقم الشاصي، فحص التوافق، أو تسجيل متجرك."
            if is_ar
            else f"That action requires signing in as a store operator in **{envelope['workspaceLabel']}**. As a **Visitor**, I can guide you via **Teacher AI** on VIN lookup, fitment checks, or store onboarding."
        )
        return {
            "reply": reply,
            "speechFriendlyReply": _strip_md(reply),
            "subagent": "teacher_ai",
            "subagentLabelAr": _SUBAGENTS["teacher_ai"]["labelAr"],
            "subagentLabelEn": _SUBAGENTS["teacher_ai"]["labelEn"],
            "followUpChips": followups[:3],
            "actionChips": actions[:3],
            "executionTrace": {
                "intent": "rbac_scope_guard",
                "subagent": "teacher_ai",
                "subagentLabelAr": _SUBAGENTS["teacher_ai"]["labelAr"],
                "subagentLabelEn": _SUBAGENTS["teacher_ai"]["labelEn"],
                "targetRouteOrModal": envelope["activeRoute"],
                "parameters": {"allowed": False},
                "safetyTier": "restricted_denied",
                "identityScope": f"{envelope['displayRoleEn']} ({envelope['actorType']})",
                "workspaceScope": f"{envelope['workspaceLabel']} · {envelope['activeScreen']}",
            },
            "contextEnvelope": envelope,
        }

    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if (teacher_mode or _TEACHER_RE.search(message or "")) and (not api_key or len(message) < 180):
        return _build_teacher_or_domain_reply(message, is_ar, accent, envelope, active_sub, confirmation_gate)

    if not api_key:
        return _build_teacher_or_domain_reply(message or "hello", is_ar, accent, envelope, active_sub, confirmation_gate)

    accent_guide = f"{_ACCENT_STYLES[accent]['chat_hint']} {slang_hint}".strip()
    system_prompt = f"""You are the unified, warm, collaborator-style AI Assistant & **Teacher AI (المعلم الذكي)** for **SpareParts-YE (spareparts-ye.online)** — Multi-Store Auto & Industrial Spare Parts Marketplace + Store ERP.

=== VERIFIED SERVER CONTEXT ENVELOPE ===
- Actor Type: {envelope['actorType']} ({envelope['displayRoleEn']} / {envelope['displayRoleAr']})
- Store / Workspace: {envelope['workspaceLabel']} (NEVER expose the word "tenant"; use "Store" / "Workspace" / "المتجر")
- Active Screen: {envelope['activeScreen']} ({envelope['activeScreenLabelEn']} / {envelope['activeScreenLabelAr']})
- Active Subagent: {active_sub} ({sub_meta['labelEn']} / {sub_meta['labelAr']})
- Allowed Subagents: {", ".join(envelope['allowedSubagents'])}
- Privacy Scope: {envelope['privacyScope']}

=== DOMAIN SAFETY & BEST PRACTICES ===
- ALWAYS include explicit fitment/compatibility caveats before checkout or RFQ drafts (verify 17-char VIN, OEM part number, and gallery photos with seller or certified mechanic).
- Support part-number/gallery verification, 5 MB / 15s HD-first product videos, and multi-branch stock comparisons.
- NEVER auto-commit financial or DB writes from chat/voice — preserve explicit confirmation gates.
- Teacher AI style: warm, grounded collaborator check-ins with clear numbered steps.

=== RULES ===
1. Reply in the user's language (Arabic or English). {accent_guide}
2. NEVER repeat a canned welcome greeting mid-conversation.
3. Return ONLY valid JSON with keys: `reply`, `speechFriendlyReply`, `intent`, `followUpChips` (2–3 items with `labelEn`, `labelAr`, `promptEn`, `promptAr`)."""

    contents: list[dict[str, Any]] = []
    for turn in raw_history[-12:]:
        if not isinstance(turn, dict):
            continue
        txt = str(turn.get("text") or turn.get("content") or "").strip()[:1500]
        if not txt:
            continue
        role = "model" if turn.get("role") in ("assistant", "model") else "user"
        if contents and contents[-1]["role"] == role:
            contents[-1]["parts"].append({"text": txt})
        else:
            contents.append({"role": role, "parts": [{"text": txt}]})
    if contents and contents[0]["role"] == "model":
        contents = contents[1:]

    current_parts: list[dict[str, Any]] = [
        {"text": message or ("يرجى تحليل صورة القطعة المرفقة." if is_ar else "Please analyze the attached part photo.")}
    ]
    for att in (body.get("attachments") if isinstance(body.get("attachments"), list) else [])[:2]:
        if not isinstance(att, dict):
            continue
        data_url = str(att.get("dataUrl") or "")
        m = re.match(r"^data:(image/(?:jpeg|png|webp)|application/pdf);base64,(.+)$", data_url, flags=re.DOTALL)
        if m and len(m.group(2)) < 7_000_000:
            current_parts.append({"inlineData": {"mimeType": m.group(1), "data": m.group(2).strip()}})

    if contents and contents[-1]["role"] == "user":
        contents[-1]["parts"].extend(current_parts)
    else:
        contents.append({"role": "user", "parts": current_parts})

    payload_bytes = json.dumps(
        {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": contents,
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.6, "maxOutputTokens": 900},
        },
        ensure_ascii=False,
    ).encode("utf-8")

    for model in ("gemini-2.5-flash", "gemini-2.0-flash"):
        try:
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}",
                data=payload_bytes,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            parts = raw.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            raw_text = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict)).strip()
            if not raw_text:
                continue
            if raw_text.startswith("```"):
                raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.DOTALL).strip()
            parsed = json.loads(raw_text)
            if isinstance(parsed, dict) and isinstance(parsed.get("reply"), str) and parsed["reply"].strip():
                chips = [
                    c
                    for c in (parsed.get("followUpChips") if isinstance(parsed.get("followUpChips"), list) else [])[:3]
                    if isinstance(c, dict) and (c.get("labelEn") or c.get("labelAr"))
                ]
                return {
                    "reply": parsed["reply"].strip(),
                    "speechFriendlyReply": str(parsed.get("speechFriendlyReply") or "").strip() or _strip_md(parsed["reply"]),
                    "subagent": active_sub,
                    "subagentLabelAr": sub_meta["labelAr"],
                    "subagentLabelEn": sub_meta["labelEn"],
                    "followUpChips": chips if len(chips) >= 2 else followups[:3],
                    "actionChips": actions[:3],
                    "executionTrace": {
                        "intent": confirmation_gate["intent"] if confirmation_gate else str(parsed.get("intent") or active_sub)[:64],
                        "subagent": active_sub,
                        "subagentLabelAr": sub_meta["labelAr"],
                        "subagentLabelEn": sub_meta["labelEn"],
                        "targetRouteOrModal": f"/{confirmation_gate['targetShell']}" if confirmation_gate else envelope["activeRoute"],
                        "parameters": {"model": model, "accent": accent, "fitmentCaveat": True, "confirmationRequired": bool(confirmation_gate)},
                        "safetyTier": "confirmation_required" if confirmation_gate else ("guided_walkthrough" if active_sub == "teacher_ai" else "read_only"),
                        "identityScope": f"{envelope['displayRoleEn']} ({envelope['actorType']})",
                        "workspaceScope": f"{envelope['workspaceLabel']} · {envelope['activeScreen']}",
                    },
                    "confirmationGate": confirmation_gate,
                    "contextEnvelope": envelope,
                }
        except Exception:
            continue

    return _build_teacher_or_domain_reply(message or "hello", is_ar, accent, envelope, active_sub, confirmation_gate)


@router.post("/api/ai/concierge-tts")
async def spareparts_concierge_tts(request: Request):
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return JSONResponse(status_code=503, content={"error": "Neural TTS not configured."})

    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    text = _strip_md(str(body.get("text") or ""))
    if not text:
        return JSONResponse(status_code=400, content={"error": "Text is required."})

    voice = str(body.get("voice") or "Kore")
    if voice not in ("Kore", "Zephyr", "Puck", "Charon", "Fenrir"):
        voice = "Kore"
    accent = str(body.get("accent") or "msa")
    if accent not in _ACCENT_STYLES:
        accent = "msa"
    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in text)
    locale = str(body.get("locale") or ("ar-YE" if has_ar and accent != "msa" else "ar-SA" if has_ar else "en-US"))

    style_prefix = (
        _ACCENT_STYLES[accent]["tts_style"]
        if has_ar
        else "Speak the following text in a warm, natural, conversational English concierge voice:"
    )
    payload_bytes = json.dumps(
        {
            "contents": [{"parts": [{"text": f"{style_prefix}\n\n{text}"}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}},
            },
        },
        ensure_ascii=False,
    ).encode("utf-8")

    try:
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}",
            data=payload_bytes,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        parts = raw.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        inline = next((p.get("inlineData") for p in parts if isinstance(p, dict) and isinstance(p.get("inlineData"), dict) and p["inlineData"].get("data")), None)
        if not inline:
            return JSONResponse(status_code=502, content={"error": "Neural TTS returned empty audio."})

        mime = str(inline.get("mimeType") or "audio/L16;codec=pcm;rate=24000")
        b64_data = str(inline["data"])
        if "pcm" in mime.lower() or "l16" in mime.lower():
            m_rate = re.search(r"rate=(\d+)", mime)
            rate = int(m_rate.group(1)) if m_rate else 24000
            wav_bytes = _pcm_to_wav(base64.b64decode(b64_data), rate)
            return {
                "audioDataUrl": f"data:audio/wav;base64,{base64.b64encode(wav_bytes).decode('ascii')}",
                "mimeType": "audio/wav",
                "voice": voice,
                "accent": accent,
                "locale": locale,
                "provider": "gemini-tts",
            }
        clean_mime = mime.split(";")[0].strip() or "audio/mpeg"
        return {
            "audioDataUrl": f"data:{clean_mime};base64,{b64_data}",
            "mimeType": clean_mime,
            "voice": voice,
            "accent": accent,
            "locale": locale,
            "provider": "gemini-tts",
        }
    except Exception:
        return JSONResponse(status_code=502, content={"error": "Neural TTS temporarily unavailable."})
