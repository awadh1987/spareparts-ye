import type { PartRecord } from "../types/spmp.ts";

export function isPartInClientPortal(part: PartRecord): boolean {
  if (part.publishInClientPortal !== undefined) return part.publishInClientPortal;
  return Boolean(
    part.isPublished &&
      part.portalPublishStatus !== "hidden" &&
      part.portalPublishStatus !== "draft"
  );
}

export function isPartInStoreMarketplace(part: PartRecord): boolean {
  if (part.publishInStoreMarketplace !== undefined) return part.publishInStoreMarketplace;
  return Boolean(part.isPublished);
}

export function isPartInPlatformMarketplace(part: PartRecord): boolean {
  if (part.publishInPlatformMarketplace !== undefined) return part.publishInPlatformMarketplace;
  return Boolean(part.isPublished);
}
