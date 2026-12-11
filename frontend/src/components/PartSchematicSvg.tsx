import React, { useEffect, useState } from "react";
import type { SchematicKind } from "../types/spmp.ts";

interface PartSchematicSvgProps {
  kind: SchematicKind;
  sku?: string;
  customImageUrl?: string;
  className?: string;
}

export const PartSchematicSvg: React.FC<PartSchematicSvgProps> = ({
  kind,
  sku,
  customImageUrl,
  className = "w-full h-full",
}) => {
  const [imageUnavailable, setImageUnavailable] = useState(false);
  useEffect(() => setImageUnavailable(false), [customImageUrl]);
  const normalizedImageUrl = customImageUrl?.trim() || "";
  const isPlaceholder = /placeholder|example\.com|invalid-image|test-image/i.test(normalizedImageUrl);

  if (normalizedImageUrl && !isPlaceholder && !imageUnavailable) {
    return (
      <div className={`relative overflow-hidden bg-slate-100 dark:bg-[#0f241e] flex items-center justify-center ${className}`}>
        <img
          src={normalizedImageUrl}
          alt={sku || "Spare part"}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
          onError={() => setImageUnavailable(true)}
        />
      </div>
    );
  }

  return (
    <div
      className={`relative overflow-hidden bg-slate-100 dark:bg-[#0f241e] text-slate-500 dark:text-slate-400 flex flex-col items-center justify-center select-none ${className}`}
    >
      <svg style={{ direction: "ltr" }}
        viewBox="0 0 240 160"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-4/5 h-4/5 max-h-36"
        aria-hidden="true"
      >
        {/* Subtle technical blueprint grid lines */}
        <line x1="20" y1="80" x2="220" y2="80" stroke="currentColor" strokeOpacity="0.14" strokeDasharray="3 3" />
        <line x1="120" y1="16" x2="120" y2="144" stroke="currentColor" strokeOpacity="0.14" strokeDasharray="3 3" />
        <rect
          x="16"
          y="14"
          width="208"
          height="132"
          rx="8"
          stroke="currentColor"
          strokeOpacity="0.16"
          strokeWidth="1"
        />

        {kind === "brake_disc" && (
          <g>
            <circle cx="120" cy="80" r="46" stroke="currentColor" strokeWidth="5" />
            <circle cx="120" cy="80" r="34" stroke="#059669" strokeWidth="2" strokeDasharray="6 6" />
            <circle cx="120" cy="80" r="16" stroke="currentColor" strokeWidth="3" />
            <circle cx="120" cy="60" r="2.5" fill="currentColor" />
            <circle cx="140" cy="80" r="2.5" fill="currentColor" />
            <circle cx="120" cy="100" r="2.5" fill="currentColor" />
            <circle cx="100" cy="80" r="2.5" fill="currentColor" />
            <path
              d="M84 48 C104 34, 136 34, 156 48 L148 62 C132 52, 108 52, 92 62 Z"
              fill="#059669"
              fillOpacity="0.22"
              stroke="#059669"
              strokeWidth="2"
            />
          </g>
        )}

        {kind === "spin_filter" && (
          <g>
            <rect x="86" y="34" width="68" height="92" rx="10" stroke="currentColor" strokeWidth="4" />
            <rect x="94" y="26" width="52" height="10" rx="3" stroke="#059669" strokeWidth="2.5" />
            <line x1="98" y1="56" x2="142" y2="56" stroke="currentColor" strokeWidth="2.5" />
            <line x1="98" y1="74" x2="142" y2="74" stroke="#059669" strokeWidth="2.5" />
            <line x1="98" y1="92" x2="142" y2="92" stroke="currentColor" strokeWidth="2.5" />
            <line x1="98" y1="110" x2="142" y2="110" stroke="currentColor" strokeWidth="2.5" />
          </g>
        )}

        {kind === "fuel_separator" && (
          <g>
            <rect x="84" y="28" width="72" height="72" rx="8" stroke="currentColor" strokeWidth="4" />
            <path d="M90 100 L150 100 L142 128 L98 128 Z" stroke="#059669" strokeWidth="3" fill="#059669" fillOpacity="0.14" />
            <line x1="120" y1="128" x2="120" y2="138" stroke="#059669" strokeWidth="3" />
            <line x1="98" y1="50" x2="142" y2="50" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
            <line x1="98" y1="68" x2="142" y2="68" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
            <line x1="98" y1="84" x2="142" y2="84" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
          </g>
        )}

        {kind === "alternator" && (
          <g>
            <circle cx="120" cy="80" r="44" stroke="currentColor" strokeWidth="4.5" />
            <circle cx="120" cy="80" r="26" stroke="#059669" strokeWidth="2.5" strokeDasharray="8 4" />
            <circle cx="120" cy="80" r="10" fill="#059669" fillOpacity="0.3" stroke="#059669" strokeWidth="2.5" />
            <line x1="120" y1="30" x2="120" y2="44" stroke="currentColor" strokeWidth="4" />
            <line x1="120" y1="116" x2="120" y2="130" stroke="currentColor" strokeWidth="4" />
            <line x1="70" y1="80" x2="84" y2="80" stroke="currentColor" strokeWidth="4" />
            <line x1="156" y1="80" x2="170" y2="80" stroke="currentColor" strokeWidth="4" />
          </g>
        )}

        {kind === "avr_module" && (
          <g>
            <rect x="68" y="38" width="104" height="84" rx="8" stroke="currentColor" strokeWidth="3.5" />
            <rect x="82" y="52" width="44" height="32" rx="4" stroke="#059669" strokeWidth="2.5" fill="#059669" fillOpacity="0.14" />
            <circle cx="148" cy="60" r="7" stroke="currentColor" strokeWidth="2.5" />
            <circle cx="148" cy="80" r="7" stroke="#059669" strokeWidth="2.5" />
            <line x1="82" y1="102" x2="158" y2="102" stroke="currentColor" strokeWidth="3" strokeDasharray="6 6" />
          </g>
        )}

        {kind === "diesel_injector" && (
          <g>
            <rect x="106" y="24" width="28" height="58" rx="5" stroke="currentColor" strokeWidth="3.5" />
            <rect x="112" y="82" width="16" height="32" stroke="#059669" strokeWidth="3" />
            <polygon points="114,114 126,114 122,136 118,136" fill="#059669" />
            <line x1="92" y1="42" x2="148" y2="42" stroke="currentColor" strokeWidth="3" />
          </g>
        )}

        {kind === "turbocharger" && (
          <g>
            <circle cx="116" cy="84" r="38" stroke="currentColor" strokeWidth="4" />
            <path d="M116 46 L168 46 L168 68 L148 68" stroke="#059669" strokeWidth="3.5" />
            <circle cx="116" cy="84" r="18" stroke="#059669" strokeWidth="2.5" strokeDasharray="5 4" />
            <circle cx="116" cy="84" r="6" fill="currentColor" />
          </g>
        )}

        {kind === "gear" && (
          <g>
            <circle cx="120" cy="80" r="34" stroke="currentColor" strokeWidth="5" strokeDasharray="11 6" />
            <circle cx="120" cy="80" r="22" stroke="#059669" strokeWidth="3" />
            <circle cx="120" cy="80" r="9" stroke="currentColor" strokeWidth="2.5" />
          </g>
        )}
      </svg>

      {sku && (
        <span className="font-mono text-[11px] tracking-tight text-slate-500 dark:text-slate-400 pb-2">
          {sku}
        </span>
      )}
    </div>
  );
};
