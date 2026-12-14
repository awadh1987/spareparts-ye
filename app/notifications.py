from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

LOW_STOCK_THRESHOLD = Decimal("5.000")


VALID_SEVERITIES = {"info", "warning", "critical", "success"}


async def emit_notification(
    db: AsyncSession,
    *,
    tenant_id: object | None,
    recipient_scope: str,
    category: str,
    title_en: str,
    title_ar: str,
    body_en: str,
    body_ar: str,
    entity_type: str | None = None,
    entity_id: str | None = None,
    severity: str = "info",
    target_route: str | None = None,
    dedup_key: str | None = None,
    portal_client_id: object | None = None,
) -> str:
    clean_severity = severity if severity in VALID_SEVERITIES else "info"
    clean_dedup = (dedup_key or "").strip()[:160] or None
    if clean_dedup:
        existing_id = await db.scalar(
            text(
                """
                SELECT id FROM notifications
                WHERE tenant_id IS NOT DISTINCT FROM :tenant_id
                  AND recipient_scope = :recipient_scope
                  AND dedup_key = :dedup_key
                  AND is_read = FALSE
                  AND archived_at IS NULL
                ORDER BY created_at DESC
                LIMIT 1
                """
            ),
            {
                "tenant_id": tenant_id,
                "recipient_scope": recipient_scope,
                "dedup_key": clean_dedup,
            },
        )
        if existing_id is not None:
            await db.execute(
                text(
                    """
                    UPDATE notifications
                    SET category = :category,
                        title_en = :title_en,
                        title_ar = :title_ar,
                        body_en = :body_en,
                        body_ar = :body_ar,
                        entity_type = COALESCE(:entity_type, entity_type),
                        entity_id = COALESCE(:entity_id, entity_id),
                        severity = :severity,
                        target_route = COALESCE(:target_route, target_route),
                        portal_client_id = COALESCE(:portal_client_id, portal_client_id),
                        created_at = NOW()
                    WHERE id = :id
                    """
                ),
                {
                    "id": existing_id,
                    "category": category,
                    "title_en": title_en,
                    "title_ar": title_ar,
                    "body_en": body_en,
                    "body_ar": body_ar,
                    "entity_type": entity_type,
                    "entity_id": entity_id,
                    "severity": clean_severity,
                    "target_route": target_route,
                    "portal_client_id": portal_client_id,
                },
            )
            return str(existing_id)

    notification_id = uuid.uuid4()
    await db.execute(
        text(
            """
            INSERT INTO notifications (
                id, tenant_id, recipient_scope, category,
                title_en, title_ar, body_en, body_ar, entity_type, entity_id,
                severity, target_route, dedup_key, portal_client_id
            )
            VALUES (
                :id, :tenant_id, :recipient_scope, :category,
                :title_en, :title_ar, :body_en, :body_ar, :entity_type, :entity_id,
                :severity, :target_route, :dedup_key, :portal_client_id
            )
            """
        ),
        {
            "id": notification_id,
            "tenant_id": tenant_id,
            "recipient_scope": recipient_scope,
            "category": category,
            "title_en": title_en,
            "title_ar": title_ar,
            "body_en": body_en,
            "body_ar": body_ar,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "severity": clean_severity,
            "target_route": target_route,
            "dedup_key": clean_dedup,
            "portal_client_id": portal_client_id,
        },
    )
    return str(notification_id)


async def notify_client_event(
    db: AsyncSession,
    *,
    tenant_id: object,
    portal_client_id: object | None = None,
    category: str,
    title_en: str,
    title_ar: str,
    body_en: str,
    body_ar: str,
    entity_type: str | None = None,
    entity_id: str | None = None,
    severity: str = "info",
    target_route: str | None = None,
    dedup_key: str | None = None,
) -> str:
    return await emit_notification(
        db,
        tenant_id=tenant_id,
        recipient_scope="client",
        category=category,
        title_en=title_en,
        title_ar=title_ar,
        body_en=body_en,
        body_ar=body_ar,
        entity_type=entity_type,
        entity_id=entity_id,
        severity=severity,
        target_route=target_route,
        dedup_key=dedup_key,
        portal_client_id=portal_client_id,
    )


async def notify_order_created(
    db: AsyncSession,
    *,
    tenant_id: object,
    order_id: object,
    order_number: str,
) -> None:
    for scope in ("staff", "portal"):
        await emit_notification(
            db,
            tenant_id=tenant_id,
            recipient_scope=scope,
            category="orders",
            title_en="New order received",
            title_ar="تم استلام طلب جديد",
            body_en=f"Order {order_number} was submitted and is awaiting review.",
            body_ar=f"تم إرسال الطلب {order_number} وهو بانتظار المراجعة.",
            entity_type="order",
            entity_id=str(order_id),
        )


async def notify_order_status_changed(
    db: AsyncSession,
    *,
    tenant_id: object,
    order_id: object,
    order_number: str,
    status_value: str,
    portal_client_id: object | None = None,
) -> None:
    await emit_notification(
        db,
        tenant_id=tenant_id,
        recipient_scope="staff",
        category="orders",
        title_en="Order status updated",
        title_ar="تم تحديث حالة الطلب",
        body_en=f"Order {order_number} is now {status_value}.",
        body_ar=f"حالة الطلب {order_number} الآن: {status_value}.",
        entity_type="order",
        entity_id=str(order_id),
        severity="success" if status_value in {"delivered", "confirmed"} else ("warning" if status_value == "cancelled" else "info"),
        target_route="orders",
    )
    await emit_notification(
        db,
        tenant_id=tenant_id,
        recipient_scope="client" if portal_client_id is not None else "portal",
        category="orders",
        title_en="Your order status changed",
        title_ar="تم تحديث حالة طلبك",
        body_en=f"Order {order_number} is now {status_value}.",
        body_ar=f"حالة طلبك {order_number} الآن: {status_value}.",
        entity_type="order",
        entity_id=str(order_id),
        severity="success" if status_value in {"delivered", "confirmed"} else ("warning" if status_value == "cancelled" else "info"),
        target_route="orders",
        portal_client_id=portal_client_id,
    )


async def notify_low_stock(
    db: AsyncSession,
    *,
    tenant_id: object,
    part_id: object,
    sku: str,
    available_qty: Decimal,
    reorder_qty: Decimal = LOW_STOCK_THRESHOLD,
    previous_available_qty: Decimal | None = None,
) -> None:
    if available_qty > reorder_qty or (
        previous_available_qty is not None and previous_available_qty <= reorder_qty
    ):
        return
    available = f"{available_qty:.3f}"
    threshold = f"{reorder_qty:.3f}"
    await emit_notification(
        db,
        tenant_id=tenant_id,
        recipient_scope="staff",
        category="stock",
        title_en="Low stock alert",
        title_ar="تنبيه انخفاض المخزون",
        body_en=(f"SKU {sku} has {available} available; the alert threshold is {threshold}."),
        body_ar=(f"الصنف {sku} متاح منه {available}؛ حد التنبيه {threshold}."),
        entity_type="part",
        entity_id=str(part_id),
        severity="warning",
        target_route="warehouse",
        dedup_key=f"low_stock:{tenant_id}:{part_id}",
    )


async def notify_payment_event(
    db: AsyncSession,
    *,
    tenant_id: object,
    payment_id: object,
    order_id: object | None,
    event: str,
    amount: str,
    currency: str,
    transaction_ref: str,
    portal_client_id: object | None = None,
) -> None:
    events = {
        "recorded": ("Payment recorded", "تم تسجيل دفعة"),
        "settled": ("Payment settled", "تمت تسوية الدفعة"),
        "refund": ("Payment refunded", "تم رد الدفعة"),
    }
    title_en, title_ar = events[event]
    resolved_client_id = portal_client_id
    if resolved_client_id is None and order_id is not None:
        resolved_client_id = await db.scalar(
            text("SELECT portal_client_id FROM orders WHERE id = :oid"),
            {"oid": order_id},
        )
    scopes = ("staff", "portal") if order_id is not None else ("staff",)
    for scope in scopes:
        await emit_notification(
            db,
            tenant_id=tenant_id,
            recipient_scope="client" if (scope == "portal" and resolved_client_id is not None) else scope,
            category="payments",
            title_en=title_en,
            title_ar=title_ar,
            body_en=f"{amount} {currency} · reference {transaction_ref}",
            body_ar=f"{amount} {currency} · المرجع {transaction_ref}",
            entity_type="order" if order_id is not None else "payment",
            entity_id=str(order_id if order_id is not None else payment_id),
            severity="success" if event == "settled" else ("warning" if event == "refund" else "info"),
            target_route="payments",
            portal_client_id=resolved_client_id if scope == "portal" else None,
        )


async def notify_governance_submitted(
    db: AsyncSession,
    *,
    tenant_id: object,
    entity_type: str,
    entity_id: str | None,
    request_id: object,
    requested_action: str,
) -> None:
    await emit_notification(
        db,
        tenant_id=tenant_id,
        recipient_scope="admin",
        category="governance",
        title_en="Governance request awaiting review",
        title_ar="طلب حوكمة بانتظار المراجعة",
        body_en=f"A {entity_type} {requested_action} request is ready for review.",
        body_ar=f"طلب {requested_action} للعنصر {entity_type} جاهز للمراجعة.",
        entity_type=entity_type,
        entity_id=entity_id or str(request_id),
    )


async def notify_governance_reviewed(
    db: AsyncSession,
    *,
    tenant_id: object,
    entity_type: str,
    entity_id: str | None,
    request_id: object,
    decision: str,
) -> None:
    approved = decision == "approved"
    await emit_notification(
        db,
        tenant_id=tenant_id,
        recipient_scope="staff",
        category="governance",
        title_en="Governance request approved" if approved else "Governance request rejected",
        title_ar="تمت الموافقة على طلب الحوكمة" if approved else "تم رفض طلب الحوكمة",
        body_en=f"Your {entity_type} request was {decision}.",
        body_ar=f"تم {('اعتماد' if approved else 'رفض')} طلب {entity_type}.",
        entity_type=entity_type,
        entity_id=entity_id or str(request_id),
    )


async def notify_payment_submitted(
    db: AsyncSession,
    *,
    tenant_id: object,
    payment_id: object,
    tenant_slug: str,
    plan_tier: str,
) -> None:
    for scope in ("staff", "admin"):
        await emit_notification(
            db,
            tenant_id=tenant_id,
            recipient_scope=scope,
            category="payments",
            title_en="Payment proof submitted",
            title_ar="تم إرسال إثبات دفع",
            body_en=f"{tenant_slug} submitted payment proof for the {plan_tier} plan.",
            body_ar=f"أرسل المتجر {tenant_slug} إثبات دفع لخطة {plan_tier}.",
            entity_type="payment",
            entity_id=str(payment_id),
        )


async def notify_payment_reviewed(
    db: AsyncSession,
    *,
    tenant_id: object,
    payment_id: object,
    tenant_slug: str,
    decision: str,
) -> None:
    approved = decision == "approved"
    for scope in ("staff", "admin"):
        await emit_notification(
            db,
            tenant_id=tenant_id,
            recipient_scope=scope,
            category="payments",
            title_en="Payment approved" if approved else "Payment rejected",
            title_ar="تمت الموافقة على الدفع" if approved else "تم رفض الدفع",
            body_en=f"Payment review for {tenant_slug} was {decision}.",
            body_ar=f"تم {('اعتماد' if approved else 'رفض')} مراجعة الدفع للمتجر {tenant_slug}.",
            entity_type="payment",
            entity_id=str(payment_id),
        )
