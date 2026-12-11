import React, { useEffect, useState } from "react";
import { PLATFORM_LOGO_URL, safeAssetUrl } from "../utils/brandUrls.ts";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : parts[0]?.slice(0, 2) || "SP")
    .toLocaleUpperCase();
}

interface BrandImageProps {
  name: string;
  imageUrl?: string | null;
  className?: string;
}

export const StoreLogo: React.FC<BrandImageProps> = ({ name, imageUrl, className = "" }) => {
  // Fallback chain: store logo -> repo platform logo (/logo.svg) -> monogram.
  const [stage, setStage] = useState<0 | 1 | 2>(0);
  useEffect(() => setStage(0), [imageUrl]);
  const label = name.trim() || "Store";
  const monogram = initials(label);
  const safe = safeAssetUrl(imageUrl);
  const src = stage === 0 && safe ? safe : stage <= 1 ? PLATFORM_LOGO_URL : "";

  if (src) {
    return (
      <img
        src={src}
        alt={`${label} logo`}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setStage((s) => (s === 0 && safe && src === safe ? 1 : 2))}
        className={`inline-flex shrink-0 rounded-lg border border-emerald-200/80 dark:border-emerald-800/60 bg-white dark:bg-[#0a1a15] object-contain ${className}`}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={`${label} monogram`}
      className={`inline-flex shrink-0 items-center justify-center rounded-lg border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 font-bold ${className}`}
    >
      {monogram}
    </span>
  );
};

export const UserAvatar: React.FC<BrandImageProps> = ({ name, imageUrl, className = "" }) => {
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => setUnavailable(false), [imageUrl]);
  const label = name.trim() || "User";

  if (imageUrl?.trim() && !unavailable) {
    return (
      <img
        src={imageUrl}
        alt={`${label} avatar`}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setUnavailable(true)}
        className={`inline-flex shrink-0 rounded-full border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0a1a15] object-cover ${className}`}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={`${label} initials`}
      className={`inline-flex shrink-0 items-center justify-center rounded-full border border-slate-300 dark:border-[#214237] bg-slate-100 dark:bg-[#112820] text-slate-700 dark:text-emerald-200 font-bold ${className}`}
    >
      {initials(label)}
    </span>
  );
};
