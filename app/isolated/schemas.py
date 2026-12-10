from __future__ import annotations

from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class VehicleSnapshot(BaseModel):
    make: str | None = Field(default=None, max_length=80)
    model: str | None = Field(default=None, max_length=80)
    year: int | None = Field(default=None, ge=1900, le=2200)
    engine_spec: str | None = Field(default=None, max_length=120)
    chassis_code: str | None = Field(default=None, max_length=80)
    vin: str | None = Field(default=None, max_length=32)


class FitmentClassifyIn(VehicleSnapshot):
    part_id: UUID
    condition_grade: str | None = None


class VehicleIn(VehicleSnapshot):
    label: str | None = Field(default=None, max_length=120)
    make: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=80)
    year: int = Field(ge=1900, le=2200)
    engine_spec: str = Field(default="", max_length=120)
    chassis_code: str = Field(default="", max_length=80)
    vin: str | None = Field(default=None, max_length=32)


class QuickOrderLineIn(VehicleSnapshot):
    sku: str = Field(min_length=1, max_length=100)
    quantity: int = Field(gt=0, le=10000)
    store_ids: list[UUID] | None = None
    b2b_waiver: bool = False


class QuickOrderPreviewIn(BaseModel):
    lines: list[QuickOrderLineIn] = Field(min_length=1, max_length=100)


class CheckoutLineIn(VehicleSnapshot):
    offer_id: UUID
    quantity: int = Field(gt=0, le=10000)
    fitment_acknowledged: bool = False
    b2b_waiver: bool = False


class CheckoutIn(BaseModel):
    currency_code: Literal["YER", "USD", "SAR"] = "YER"
    buyer_contact: dict[str, str] = Field(default_factory=dict)
    lines: list[CheckoutLineIn] = Field(min_length=1, max_length=100)
    price_confirmed: bool = False


class RfqCreateIn(BaseModel):
    part_description: str = Field(min_length=2, max_length=1000)
    oem_part_number: str | None = Field(default=None, max_length=100)
    sku: str | None = Field(default=None, max_length=100)
    quantity_needed: int = Field(default=1, gt=0, le=10000)
    preferred_condition: Literal["ANY", "NEW_OEM", "AFTERMARKET", "REFURBISHED", "USED"] = "ANY"
    vehicle: VehicleSnapshot = Field(default_factory=VehicleSnapshot)
    buyer_contact: dict[str, str] = Field(default_factory=dict)
    expires_in_hours: int = Field(default=72, ge=1, le=720)
    attachment_keys: list[str] = Field(default_factory=list, max_length=8)


class StoreQuoteIn(BaseModel):
    offered_part_id: UUID | None = None
    condition_grade: Literal["NEW_OEM", "AFTERMARKET", "REFURBISHED", "USED"]
    unit_price: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    delivery_fee: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=2)
    currency_code: Literal["YER", "USD", "SAR"] = "YER"
    lead_time_hours: int = Field(default=24, gt=0, le=8760)
    notes: str | None = Field(default=None, max_length=2000)


class CounterOfferIn(BaseModel):
    proposed_unit_price: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    proposed_delivery_fee: Decimal = Field(
        default=Decimal("0"), ge=0, max_digits=14, decimal_places=2
    )
    message: str | None = Field(default=None, max_length=2000)


class RmaCreateIn(BaseModel):
    sub_order_id: UUID
    sub_order_line_id: UUID
    quantity: int = Field(gt=0, le=10000)
    reason_code: Literal[
        "WRONG_FITMENT", "DEFECTIVE_WARRANTY", "DAMAGED_IN_TRANSIT", "NO_LONGER_NEEDED"
    ]
    resolution_type: Literal["REFUND", "REPLACEMENT", "STORE_CREDIT"] = "REFUND"
    return_carrier_name: str | None = Field(default=None, max_length=100)
    return_tracking_code: str | None = Field(default=None, max_length=100)


class RmaResolveIn(BaseModel):
    disposition: Literal["RESTOCK_SELLABLE", "SCRAP_DAMAGED", "SUPPLIER_WARRANTY"]
    quantity_accepted: int = Field(ge=0, le=10000)
    refund_amount: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=2)
    notes: str | None = Field(default=None, max_length=2000)
    quarantine_bin: str | None = Field(default=None, max_length=64)


class InventoryImportPreviewIn(BaseModel):
    rows: list[dict[str, object]] = Field(min_length=1, max_length=10000)


class ProvisionStoreIn(BaseModel):
    slug: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", min_length=1, max_length=52)
    display_name: str = Field(min_length=1, max_length=160)
    db_host: str = Field(min_length=1, max_length=255)
    db_port: int = Field(default=5432, ge=1, le=65535)
    db_secret_ref: str = Field(pattern=r"^env://[A-Z][A-Z0-9_]{0,127}$", max_length=255)
    owner_user_id: UUID
    currency_code: Literal["YER", "USD", "SAR"] = "YER"


class FleetMigrationIn(BaseModel):
    store_ids: list[UUID] = Field(min_length=1, max_length=500)
    phase: Literal["EXPAND", "BACKFILL", "CONTRACT"] = "EXPAND"


class RestoreStoreIn(BaseModel):
    backup_id: UUID
