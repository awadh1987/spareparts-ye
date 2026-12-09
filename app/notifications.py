from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

LOW_STOCK_THRESHOLD = Decimal("5.000")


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
) -> str:
    notification_id = uuid.uuid4()
    await db.execute(
        text(
            """
            INSERT INTO notifications (
                id, tenant_id, recipient_scope, category,
                title_en, title_ar, body_en, body_ar, entity_type, entity_id
            )
            VALUES (
                :id, :tenant_id, :recipient_scope, :category,
                :title_en, :title_ar, :body_en, :body_ar, :entity_type, :entity_id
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
        },
    )
    return str(notification_id)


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
    )
    await emit_notification(
        db,
        tenant_id=tenant_id,
        recipient_scope="portal",
        category="orders",
        title_en="Your order status changed",
        title_ar="تم تحديث حالة طلبك",
        body_en=f"Order {order_number} is now {status_value}.",
        body_ar=f"حالة طلبك {order_number} الآن: {status_value}.",
        entity_type="order",
        entity_id=str(order_id),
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
) -> None:
    events = {
        "recorded": ("Payment recorded", "تم تسجيل دفعة"),
        "settled": ("Payment settled", "تمت تسوية الدفعة"),
        "refund": ("Payment refunded", "تم رد الدفعة"),
    }
    title_en, title_ar = events[event]
    scopes = ("staff", "portal") if order_id is not None else ("staff",)
    for scope in scopes:
        await emit_notification(
            db,
            tenant_id=tenant_id,
            recipient_scope=scope,
            category="payments",
            title_en=title_en,
            title_ar=title_ar,
            body_en=f"{amount} {currency} · reference {transaction_ref}",
            body_ar=f"{amount} {currency} · المرجع {transaction_ref}",
            entity_type="order" if order_id is not None else "payment",
            entity_id=str(order_id if order_id is not None else payment_id),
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
