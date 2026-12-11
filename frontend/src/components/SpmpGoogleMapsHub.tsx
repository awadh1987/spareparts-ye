import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  APILoadingStatus,
  useMap,
  useMapsLibrary,
} from "@vis.gl/react-google-maps";
import {
  Compass,
  MapPin,
  Navigation,
  RefreshCw,
  Route as RouteIcon,
  Search,
  Star,
  Truck,
  Warehouse,
  X,
} from "lucide-react";
import { useSpmp } from "../context/SpmpContext.tsx";
import type { Language } from "../types/spmp.ts";
import { tr } from "../utils/formatters.ts";

/**
 * Tier-2 quota exhaustion detector for Places API (New) & Routes API SDK promises.
 * Avoids false positives on empty results or normal validation errors.
 */
function checkAndSignalGmpQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? "");
  if (
    msg.includes("429") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.includes("OVER_QUERY_LIMIT") ||
    msg.includes("OverQuota") ||
    msg.includes("QuotaExceeded")
  ) {
    window.dispatchEvent(new CustomEvent("gmp-quota-exceeded"));
    return true;
  }
  return false;
}

export interface LivePlaceSummary {
  id: string;
  displayName: string;
  formattedAddress: string;
  location: google.maps.LatLngLiteral;
  rating?: number | null;
  userRatingCount?: number | null;
  businessStatus?: string | null;
}

export interface LiveRouteSummary {
  originLabel: string;
  destinationLabel: string;
  distanceKm: string;
  durationMinutes: number;
}

function toLatLngLiteral(
  loc: google.maps.LatLng | google.maps.LatLngLiteral | null | undefined
): google.maps.LatLngLiteral | null {
  if (!loc) return null;
  const lat = typeof loc.lat === "function" ? loc.lat() : loc.lat;
  const lng = typeof loc.lng === "function" ? loc.lng() : loc.lng;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  return { lat, lng };
}

/* ============================================================================
   1. SESSION-TOKEN AUTOCOMPLETE INPUT (Places API New)
   ============================================================================ */
const PlaceAutocompleteBox: React.FC<{
  lang: Language;
  label: string;
  placeholder: string;
  selectedLabel: string;
  onSelectPlace: (place: LivePlaceSummary) => void;
  onClear: () => void;
}> = ({ lang, label, placeholder, selectedLabel, onSelectPlace, onClear }) => {
  const placesLib = useMapsLibrary("places");
  const [inputValue, setInputValue] = useState("");
  const [suggestions, setSuggestions] = useState<
    google.maps.places.AutocompleteSuggestion[]
  >([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const sessionTokenRef =
    useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const onSelectRef = useRef(onSelectPlace);

  useEffect(() => {
    onSelectRef.current = onSelectPlace;
  });

  const trimmed = inputValue.trim();

  useEffect(() => {
    if (!placesLib) return;
    if (trimmed.length < 2) {
      lastFetchedKeyRef.current = null;
      setSuggestions((prev) => (prev.length > 0 ? [] : prev));
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    const requestKey = `${trimmed}::${lang}::${retryTick}`;
    if (lastFetchedKeyRef.current === requestKey) return;

    let cancelled = false;
    let settled = false;

    const timerId = window.setTimeout(() => {
      if (cancelled) return;
      lastFetchedKeyRef.current = requestKey;

      const { AutocompleteSessionToken, AutocompleteSuggestion } = placesLib;
      if (!sessionTokenRef.current) {
        sessionTokenRef.current = new AutocompleteSessionToken();
      }

      setLoading(true);
      setErrorMsg(null);

      AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input: trimmed,
        language: lang === "ar" ? "ar" : "en",
        sessionToken: sessionTokenRef.current,
      })
        .then((res) => {
          if (cancelled) return;
          settled = true;
          setSuggestions(res?.suggestions ?? []);
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          settled = true;
          checkAndSignalGmpQuotaError(err);
          setSuggestions([]);
          setLoading(false);
          setErrorMsg(
            tr(
              lang,
              "تعذر تحميل اقتراحات العناوين حالياً.",
              "Unable to fetch place predictions."
            )
          );
          console.error("AutocompleteSuggestion failed:", err);
        });
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      if (!settled && lastFetchedKeyRef.current === requestKey) {
        lastFetchedKeyRef.current = null;
        setLoading(false);
      }
    };
  }, [placesLib, trimmed, lang, retryTick]);

  const resetSession = useCallback(() => {
    sessionTokenRef.current = null;
    lastFetchedKeyRef.current = null;
    setSuggestions([]);
    setErrorMsg(null);
    setLoading(false);
  }, []);

  const handlePickSuggestion = useCallback(
    async (suggestion: google.maps.places.AutocompleteSuggestion) => {
      if (!placesLib || !suggestion.placePrediction) return;
      const place = suggestion.placePrediction.toPlace();
      try {
        await place.fetchFields({
          fields: ["id", "displayName", "formattedAddress", "location", "viewport"],
        });
        const coords = toLatLngLiteral(place.location);
        if (coords) {
          onSelectRef.current({
            id: place.id || `${coords.lat},${coords.lng}`,
            displayName:
              place.displayName ||
              suggestion.placePrediction.text?.text ||
              trimmed,
            formattedAddress: place.formattedAddress || "",
            location: coords,
          });
        }
        setInputValue("");
        resetSession();
      } catch (err: unknown) {
        checkAndSignalGmpQuotaError(err);
        console.error("place.fetchFields failed:", err);
      }
    },
    [placesLib, resetSession, trimmed]
  );

  return (
    <div className="relative space-y-1">
      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
        {label}
      </label>

      {selectedLabel ? (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-emerald-500/60 bg-emerald-500/10 text-xs">
          <span className="font-semibold text-slate-900 dark:text-white truncate">
            {selectedLabel}
          </span>
          <button
            type="button"
            onClick={() => {
              resetSession();
              onClear();
            }}
            className="p-1 rounded-md hover:bg-slate-200/70 dark:hover:bg-[#19352c] text-slate-500 shrink-0"
            aria-label="Clear location"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={placeholder}
            className="w-full ps-8 pe-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#08130f] text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
          <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-2.5 pointer-events-none" />
          {loading && (
            <RefreshCw className="w-3.5 h-3.5 text-emerald-500 animate-spin absolute end-2.5 top-2.5" />
          )}
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center justify-between text-[11px] text-rose-600 dark:text-rose-400 pt-0.5">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => {
              lastFetchedKeyRef.current = null;
              setErrorMsg(null);
              setRetryTick((c) => c + 1);
            }}
            className="underline font-semibold"
          >
            {tr(lang, "إعادة المحاولة", "Retry")}
          </button>
        </div>
      )}

      {suggestions.length > 0 && !selectedLabel && (
        <ul className="absolute z-30 mt-1 w-full max-h-52 overflow-y-auto rounded-xl border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0c1d17] shadow-xl divide-y divide-slate-100 dark:divide-[#193229] text-xs">
          {suggestions.map((s, idx) => {
            const pred = s.placePrediction;
            if (!pred) return null;
            return (
              <li key={pred.placeId || `pred-${idx}`}>
                <button
                  type="button"
                  onClick={() => void handlePickSuggestion(s)}
                  className="w-full text-start px-3 py-2 hover:bg-emerald-50 dark:hover:bg-[#132b23] flex items-start gap-2 transition-colors"
                >
                  <MapPin className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span className="text-slate-800 dark:text-slate-100 leading-snug">
                    {pred.text?.text}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

/* ============================================================================
   2. ADVANCED MARKER WITH INFOWINDOW
   ============================================================================ */
const PlaceAdvancedPin: React.FC<{
  place: LivePlaceSummary;
  variant: "result" | "origin" | "destination";
  lang: Language;
  isSelected: boolean;
  onSelect: () => void;
  onCloseInfo: () => void;
  onSetAsOrigin: (p: LivePlaceSummary) => void;
  onSetAsDestination: (p: LivePlaceSummary) => void;
}> = ({
  place,
  variant,
  lang,
  isSelected,
  onSelect,
  onCloseInfo,
  onSetAsOrigin,
  onSetAsDestination,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();

  const bg =
    variant === "origin"
      ? "#059669"
      : variant === "destination"
        ? "#2563eb"
        : "#0f766e";
  const border =
    variant === "origin"
      ? "#064e3b"
      : variant === "destination"
        ? "#1e3a8a"
        : "#134e4a";

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={place.location}
        title={place.displayName}
        onClick={onSelect}
      >
        <Pin background={bg} borderColor={border} glyphColor="#ffffff" />
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow anchor={marker} maxWidth={280} onCloseClick={onCloseInfo}>
          <div
            dir={lang === "ar" ? "rtl" : "ltr"}
            className="text-slate-900 space-y-1.5 text-xs p-0.5"
          >
            <p className="font-bold text-sm leading-snug">{place.displayName}</p>
            {place.formattedAddress && (
              <p className="text-[11px] text-slate-600 leading-snug">
                {place.formattedAddress}
              </p>
            )}
            {typeof place.rating === "number" && (
              <p className="text-[11px] font-mono tabular-nums text-amber-700 flex items-center gap-1">
                <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                <span>
                  {place.rating.toFixed(1)}
                  {typeof place.userRatingCount === "number"
                    ? ` (${place.userRatingCount})`
                    : ""}
                </span>
              </p>
            )}
            <div className="pt-1.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => onSetAsOrigin(place)}
                className="px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
              >
                {tr(lang, "نقطة الانطلاق (مستودع)", "Set Origin")}
              </button>
              <button
                type="button"
                onClick={() => onSetAsDestination(place)}
                className="px-2 py-1 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold"
              >
                {tr(lang, "وجهة التوصيل (ورشة)", "Set Destination")}
              </button>
            </div>
          </div>
        </InfoWindow>
      )}
    </>
  );
};

/* ============================================================================
   3. MODERN ROUTES API POLYLINE & CAMERA CONTROLLER
      Uses useMapsLibrary('routes').Route.computeRoutes + useRef polylines
   ============================================================================ */
const ActiveRouteLayer: React.FC<{
  lang: Language;
  origin: LivePlaceSummary | null;
  destination: LivePlaceSummary | null;
  placesToFrame: LivePlaceSummary[];
  onRouteCalculated: (summary: LiveRouteSummary | null) => void;
  onRouteError: (msg: string | null) => void;
  onRouteLoading: (loading: boolean) => void;
}> = ({
  lang,
  origin,
  destination,
  placesToFrame,
  onRouteCalculated,
  onRouteError,
  onRouteLoading,
}) => {
  const map = useMap();
  const routesLib = useMapsLibrary("routes");
  const coreLib = useMapsLibrary("core");

  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const inFlightRef = useRef<{
    key: string;
    promise: ReturnType<typeof google.maps.routes.Route.computeRoutes>;
  } | null>(null);

  const originRef = useRef(origin);
  const destinationRef = useRef(destination);
  const onCalcRef = useRef(onRouteCalculated);
  const onErrRef = useRef(onRouteError);
  const onLoadRef = useRef(onRouteLoading);

  useEffect(() => {
    originRef.current = origin;
    destinationRef.current = destination;
    onCalcRef.current = onRouteCalculated;
    onErrRef.current = onRouteError;
    onLoadRef.current = onRouteLoading;
  });

  // Fit bounds when search results change (and no active route overrides viewport)
  const placesSignature = placesToFrame
    .map((p) => `${p.location.lat.toFixed(5)},${p.location.lng.toFixed(5)}`)
    .join("|");

  useEffect(() => {
    if (!map || !coreLib || placesToFrame.length === 0) return;
    if (originRef.current && destinationRef.current) return;
    if (placesToFrame.length === 1) {
      map.panTo(placesToFrame[0].location);
      map.setZoom(14);
      return;
    }
    const bounds = new coreLib.LatLngBounds();
    placesToFrame.forEach((p) => bounds.extend(p.location));
    map.fitBounds(bounds, 48);
  }, [map, coreLib, placesSignature, placesToFrame]);

  // Primitive keys only to prevent infinite useEffect loops
  const originKey = origin
    ? `${origin.location.lat.toFixed(6)},${origin.location.lng.toFixed(6)}`
    : "";
  const destinationKey = destination
    ? `${destination.location.lat.toFixed(6)},${destination.location.lng.toFixed(6)}`
    : "";

  useEffect(() => {
    if (!originKey || !destinationKey) {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
      lastFetchedKeyRef.current = null;
      inFlightRef.current = null;
      onCalcRef.current(null);
      onErrRef.current(null);
      onLoadRef.current(false);
      return;
    }

    if (!routesLib || !map) {
      onLoadRef.current(false);
      return;
    }

    const requestKey = `${originKey}->${destinationKey}:DRIVING`;
    if (lastFetchedKeyRef.current === requestKey) {
      polylinesRef.current.forEach((p) => {
        if (p.getMap() !== map) p.setMap(map);
      });
      onLoadRef.current(false);
      return;
    }

    let cancelled = false;
    let activePromise: ReturnType<typeof google.maps.routes.Route.computeRoutes>;

    if (inFlightRef.current?.key === requestKey) {
      activePromise = inFlightRef.current.promise;
    } else {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];

      const orig = originRef.current!;
      const dest = destinationRef.current!;

      const request: google.maps.routes.ComputeRoutesRequest = {
        origin: orig.location,
        destination: dest.location,
        travelMode: "DRIVING",
        fields: ["path", "distanceMeters", "durationMillis", "viewport"],
      };

      activePromise = routesLib.Route.computeRoutes(request);
      inFlightRef.current = { key: requestKey, promise: activePromise };
    }

    onErrRef.current(null);
    onLoadRef.current(true);

    activePromise
      .then(({ routes }) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) {
          inFlightRef.current = null;
        }
        lastFetchedKeyRef.current = requestKey;
        onLoadRef.current(false);

        const primaryRoute = routes?.[0];
        if (!primaryRoute) {
          onCalcRef.current(null);
          onErrRef.current(
            tr(
              lang,
              "لم يتم العثور على مسار قيادة بري بين النقطتين.",
              "No driving route found between the selected points."
            )
          );
          return;
        }

        const newPolylines = primaryRoute.createPolylines();
        newPolylines.forEach((poly: google.maps.Polyline) => {
          poly.setOptions({
            strokeColor: "#059669",
            strokeWeight: 5,
            strokeOpacity: 0.9,
          });
          poly.setMap(map);
        });
        polylinesRef.current = newPolylines;

        if (primaryRoute.viewport) {
          map.fitBounds(primaryRoute.viewport, 56);
        }

        const distKm = ((primaryRoute.distanceMeters ?? 0) / 1000).toFixed(1);
        const durMins = Math.max(
          1,
          Math.round((primaryRoute.durationMillis ?? 0) / 60000)
        );

        onCalcRef.current({
          originLabel: originRef.current?.displayName ?? "",
          destinationLabel: destinationRef.current?.displayName ?? "",
          distanceKm: distKm,
          durationMinutes: durMins,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) {
          inFlightRef.current = null;
        }
        // Latch lastFetchedKeyRef on error so failed route calls never auto-retry
        lastFetchedKeyRef.current = requestKey;
        onLoadRef.current(false);
        onCalcRef.current(null);
        checkAndSignalGmpQuotaError(err);
        console.error("Route.computeRoutes failed:", err);
        onErrRef.current(
          tr(
            lang,
            "تعذر حساب المسار حالياً. تحقق من الشبكة أو حصة مفتاح الخرائط.",
            "Unable to compute route. Please check your network or API quota."
          )
        );
      });

    return () => {
      cancelled = true;
    };
  }, [routesLib, map, originKey, destinationKey, lang]);

  useEffect(() => {
    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, []);

  return null;
};

/* ============================================================================
   4. INNER INTERACTIVE WORKSPACE (Places Text Search + Autocomplete + Routes)
   ============================================================================ */
interface MapsInnerProps {
  scope: "platform" | "store";
  storeCityQuery?: string;
  titleAr?: string;
  titleEn?: string;
  compact?: boolean;
  onApplyRouteToForm?: (summary: LiveRouteSummary) => void;
}

const SpmpMapsInner: React.FC<MapsInnerProps> = ({
  scope,
  storeCityQuery,
  titleAr,
  titleEn,
  compact = false,
  onApplyRouteToForm,
}) => {
  const { state, lang, activeStore } = useSpmp();
  const placesLib = useMapsLibrary("places");
  const apiStatus = useApiLoadingStatus();

  const [queryText, setQueryText] = useState(
    storeCityQuery ||
      (scope === "store"
        ? `Auto spare parts ${activeStore.cityEn || "Sana'a"}`
        : "Auto spare parts Sana'a Yemen")
  );
  const [results, setResults] = useState<LivePlaceSummary[]>([]);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);

  const [originPlace, setOriginPlace] = useState<LivePlaceSummary | null>(null);
  const [destinationPlace, setDestinationPlace] =
    useState<LivePlaceSummary | null>(null);
  const [routeSummary, setRouteSummary] = useState<LiveRouteSummary | null>(
    null
  );
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);

  const lastSearchKeyRef = useRef<string | null>(null);

  const executeLivePlaceSearch = useCallback(
    async (rawQuery: string, force = false) => {
      const cleaned = rawQuery.trim();
      if (!placesLib || !cleaned) return;
      const key = `${cleaned}::${lang}`;
      if (!force && lastSearchKeyRef.current === key) return;
      lastSearchKeyRef.current = key;

      setSearching(true);
      setSearchMessage(null);

      try {
        const { places } = await placesLib.Place.searchByText({
          textQuery: cleaned,
          fields: [
            "id",
            "displayName",
            "formattedAddress",
            "location",
            "rating",
            "userRatingCount",
            "businessStatus",
          ],
          language: lang === "ar" ? "ar" : "en",
          maxResultCount: 8,
        });

        const mapped: LivePlaceSummary[] = [];
        for (const p of places ?? []) {
          const coords = toLatLngLiteral(p.location);
          if (!coords) continue;
          mapped.push({
            id: p.id || `${coords.lat},${coords.lng}`,
            displayName: p.displayName || cleaned,
            formattedAddress: p.formattedAddress || "",
            location: coords,
            rating: p.rating,
            userRatingCount: p.userRatingCount,
            businessStatus: p.businessStatus,
          });
        }

        setResults(mapped);
        if (mapped.length > 0) {
          setSelectedPlaceId(mapped[0].id);
        } else {
          setSearchMessage(
            tr(
              lang,
              "لم يتم العثور على مواقع مطابقة لهذا البحث.",
              "No matching places returned for this search."
            )
          );
        }
      } catch (err: unknown) {
        checkAndSignalGmpQuotaError(err);
        console.error("Place.searchByText failed:", err);
        setSearchMessage(
          tr(
            lang,
            "تعذر تنفيذ البحث الجغرافي حالياً.",
            "Place search could not be completed."
          )
        );
      } finally {
        setSearching(false);
      }
    },
    [placesLib, lang]
  );

  // Quick live search presets derived from active platform stores / verticals (no hardcoded lat/lng)
  const quickSearchPresets =
    scope === "store"
      ? [
          {
            labelAr: `قطع غيار — ${activeStore.cityAr}`,
            labelEn: `Spare Parts — ${activeStore.cityEn}`,
            query: `Auto spare parts ${activeStore.cityEn}`,
          },
          {
            labelAr: `ورش الصيانة — ${activeStore.cityAr}`,
            labelEn: `Repair Workshops — ${activeStore.cityEn}`,
            query: `Auto repair workshop ${activeStore.cityEn}`,
          },
          {
            labelAr: `شحن ومستودعات — ${activeStore.cityAr}`,
            labelEn: `Logistics & Warehouses — ${activeStore.cityEn}`,
            query: `Logistics freight warehouse ${activeStore.cityEn}`,
          },
        ]
      : state.stores.slice(0, 4).map((st) => ({
          labelAr: `${st.nameAr.split(" ").slice(0, 3).join(" ")} (${st.cityAr})`,
          labelEn: `${st.cityEn} · ${
            st.primaryVertical === "auto_vehicle" ? "Auto Parts" : "Power & Heavy"
          }`,
          query:
            st.primaryVertical === "auto_vehicle"
              ? `Auto spare parts ${st.cityEn} Yemen`
              : `Industrial generator heavy equipment ${st.cityEn} Yemen`,
        }));

  const placesToFrame: LivePlaceSummary[] = [
    ...(originPlace ? [originPlace] : []),
    ...(destinationPlace ? [destinationPlace] : []),
    ...results,
  ];

  return (
    <section className="spmp-card rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-4 sm:p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Compass className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>
              {titleAr || titleEn
                ? tr(lang, titleAr || "", titleEn || "")
                : scope === "store"
                  ? tr(
                      lang,
                      `خريطة المستودعات وتخطيط مسارات التوصيل للورش — ${activeStore.nameAr}`,
                      `Warehouse & Workshop Delivery Route Map — ${activeStore.nameEn}`
                    )
                  : tr(
                      lang,
                      "الخريطة التفاعلية لمراكز قطع الغيار والمستودعات ومسارات التوريد",
                      "Interactive Spare Parts Hubs, Warehouses & Delivery Routes Map"
                    )}
            </span>
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {tr(
              lang,
              "ابحث مباشرة عبر خرائط Google عن مراكز قطع الغيار والورش، واحسب مسافة وزمن التوصيل البري بين المستودع والعميل.",
              "Search real spare-parts hubs and client workshops on Google Maps and calculate live driving routes and ETAs."
            )}
          </p>
        </div>

        {/* Live Quick Hub Search Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          {quickSearchPresets.map((preset) => (
            <button
              key={preset.query}
              type="button"
              onClick={() => {
                setQueryText(preset.query);
                void executeLivePlaceSearch(preset.query, true);
              }}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-500 text-xs font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 transition-colors"
            >
              {tr(lang, preset.labelAr, preset.labelEn)}
            </button>
          ))}
        </div>
      </div>

      {/* Main 2-Column Split: Controls Sidebar + Sized Google Map Canvas */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left Control Column */}
        <div className="lg:col-span-4 flex flex-col gap-3">
          {/* 1. Live Places Text Search Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void executeLivePlaceSearch(queryText, true);
            }}
            className="space-y-2 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#08130f] p-3"
          >
            <label className="block text-xs font-bold text-slate-800 dark:text-slate-200">
              {tr(
                lang,
                "بحث المواقع والمراكز والورش (Places Search)",
                "Live Places & Workshop Search"
              )}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder={tr(
                  lang,
                  "مثال: قطع غيار سيارات صنعاء / مولدات عدن...",
                  "e.g. Auto spare parts Sana'a / Workshops Aden..."
                )}
                className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 dark:border-[#214237] bg-white dark:bg-[#0b1b16] text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={searching || !placesLib}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap shrink-0"
              >
                {searching ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                <span>{tr(lang, "بحث", "Search")}</span>
              </button>
            </div>
            {searchMessage && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {searchMessage}
              </p>
            )}
          </form>

          {/* 2. Origin Warehouse -> Destination Workshop Route Calculator */}
          <div className="space-y-2.5 rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#08130f] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
                <RouteIcon className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {tr(
                    lang,
                    "حاسبة مسار التوصيل (Routes API)",
                    "Delivery Route & ETA Calculator"
                  )}
                </span>
              </span>
              {(originPlace || destinationPlace) && (
                <button
                  type="button"
                  onClick={() => {
                    setOriginPlace(null);
                    setDestinationPlace(null);
                    setRouteSummary(null);
                    setRouteError(null);
                  }}
                  className="text-[11px] font-semibold text-slate-500 hover:text-rose-600"
                >
                  {tr(lang, "مسح المسار", "Reset")}
                </button>
              )}
            </div>

            <PlaceAutocompleteBox
              lang={lang}
              label={tr(
                lang,
                "نقطة الانطلاق (المستودع / المتجر):",
                "Origin (Warehouse / Store Hub):"
              )}
              placeholder={tr(
                lang,
                "ابحث عن عنوان المستودع أو اختر من الدبابيس...",
                "Type origin address or pick a map pin..."
              )}
              selectedLabel={originPlace?.displayName || ""}
              onSelectPlace={setOriginPlace}
              onClear={() => setOriginPlace(null)}
            />

            <PlaceAutocompleteBox
              lang={lang}
              label={tr(
                lang,
                "وجهة التسليم (الورشة / العميل):",
                "Destination (Workshop / Buyer):"
              )}
              placeholder={tr(
                lang,
                "ابحث عن موقع الورشة أو العميل...",
                "Type workshop or destination address..."
              )}
              selectedLabel={destinationPlace?.displayName || ""}
              onSelectPlace={setDestinationPlace}
              onClear={() => setDestinationPlace(null)}
            />

            {routeLoading && (
              <p className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>
                  {tr(lang, "جارٍ حساب المسار البري...", "Computing driving route...")}
                </span>
              </p>
            )}

            {routeError && (
              <p className="text-xs text-rose-600 dark:text-rose-400">{routeError}</p>
            )}

            {routeSummary && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-2.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-300 inline-flex items-center gap-1">
                    <Truck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>{tr(lang, "المسافة والزمن المقدر:", "Distance & ETA:")}</span>
                  </span>
                  <span className="font-mono font-bold tabular-nums text-emerald-800 dark:text-emerald-300">
                    {routeSummary.distanceKm} km · {routeSummary.durationMinutes}{" "}
                    {tr(lang, "دقيقة", "min")}
                  </span>
                </div>
                {onApplyRouteToForm && (
                  <button
                    type="button"
                    onClick={() => onApplyRouteToForm(routeSummary)}
                    className="w-full py-1.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    <span>
                      {tr(
                        lang,
                        "اعتماد المسار في رحلة التوصيل",
                        "Apply Route to Dispatch Trip"
                      )}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 3. Live Returned Places List */}
          {results.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-slate-50/70 dark:bg-[#08130f] p-2.5 space-y-1.5 max-h-48 overflow-y-auto">
              <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 px-1">
                {tr(lang, "نتائج البحث المباشرة", "Live Map Results")} (
                <span className="font-mono tabular-nums">{results.length}</span>)
              </p>
              {results.map((item) => (
                <div
                  key={item.id}
                  className={`rounded-lg p-2 text-xs transition-colors flex items-start justify-between gap-2 ${
                    selectedPlaceId === item.id
                      ? "bg-emerald-500/15 border border-emerald-500/40"
                      : "hover:bg-white dark:hover:bg-[#0e221c]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedPlaceId(item.id)}
                    className="text-start min-w-0 flex-1"
                  >
                    <p className="font-semibold text-slate-900 dark:text-white truncate">
                      {item.displayName}
                    </p>
                    {item.formattedAddress && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {item.formattedAddress}
                      </p>
                    )}
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      title={tr(lang, "تعيين كمستودع انطلاق", "Set as Origin")}
                      onClick={() => setOriginPlace(item)}
                      className="p-1 rounded-md border border-slate-200 dark:border-[#214237] hover:border-emerald-500 text-emerald-700 dark:text-emerald-400"
                    >
                      <Warehouse className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title={tr(lang, "تعيين كوجهة توصيل", "Set as Destination")}
                      onClick={() => setDestinationPlace(item)}
                      className="p-1 rounded-md border border-slate-200 dark:border-[#214237] hover:border-blue-500 text-blue-700 dark:text-blue-400"
                    >
                      <Truck className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Sized Google Map Canvas (CF2 explicit height + CF9 mapId + mandatory attribution ID) */}
        <div
          className={`lg:col-span-8 rounded-xl overflow-hidden border border-slate-200 dark:border-[#1c382f] relative ${
            compact ? "h-[380px]" : "h-[460px]"
          }`}
        >
          {apiStatus === APILoadingStatus.AUTH_FAILURE ||
          apiStatus === APILoadingStatus.FAILED ? (
            <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-slate-50 dark:bg-[#08130f] space-y-2">
              <Compass className="w-7 h-7 text-amber-500" />
              <p className="text-sm font-bold text-slate-900 dark:text-white">
                {tr(
                  lang,
                  "تعذر تهيئة خريطة Google Maps حالياً",
                  "Unable to initialize Google Maps right now"
                )}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
                {tr(
                  lang,
                  "يرجى التحقق من اتصال الشبكة أو صلاحية وحصة مفتاح VITE_GOOGLE_MAPS_API_KEY.",
                  "Please verify your network connection or VITE_GOOGLE_MAPS_API_KEY configuration and quota."
                )}
              </p>
            </div>
          ) : (
            <GoogleMap
              mapId="DEMO_MAP_ID"
              defaultCenter={{ lat: 0, lng: 0 }}
              defaultZoom={2}
              gestureHandling="greedy"
              internalUsageAttributionIds={["gmp_mcp_codeassist_v1_aistudio"]}
              style={{ width: "100%", height: "100%" }}
            >
              {/* Search Result Advanced Markers */}
              {results.map((place) => (
                <PlaceAdvancedPin
                  key={place.id}
                  place={place}
                  variant="result"
                  lang={lang}
                  isSelected={selectedPlaceId === place.id}
                  onSelect={() => setSelectedPlaceId(place.id)}
                  onCloseInfo={() => setSelectedPlaceId(null)}
                  onSetAsOrigin={(p) => {
                    setOriginPlace(p);
                    setSelectedPlaceId(null);
                  }}
                  onSetAsDestination={(p) => {
                    setDestinationPlace(p);
                    setSelectedPlaceId(null);
                  }}
                />
              ))}

              {/* Dedicated Origin Pin */}
              {originPlace && (
                <PlaceAdvancedPin
                  place={originPlace}
                  variant="origin"
                  lang={lang}
                  isSelected={selectedPlaceId === `origin-${originPlace.id}`}
                  onSelect={() => setSelectedPlaceId(`origin-${originPlace.id}`)}
                  onCloseInfo={() => setSelectedPlaceId(null)}
                  onSetAsOrigin={setOriginPlace}
                  onSetAsDestination={setDestinationPlace}
                />
              )}

              {/* Dedicated Destination Pin */}
              {destinationPlace && (
                <PlaceAdvancedPin
                  place={destinationPlace}
                  variant="destination"
                  lang={lang}
                  isSelected={selectedPlaceId === `dest-${destinationPlace.id}`}
                  onSelect={() => setSelectedPlaceId(`dest-${destinationPlace.id}`)}
                  onCloseInfo={() => setSelectedPlaceId(null)}
                  onSetAsOrigin={setOriginPlace}
                  onSetAsDestination={setDestinationPlace}
                />
              )}

              {/* Modern Routes API Layer */}
              <ActiveRouteLayer
                lang={lang}
                origin={originPlace}
                destination={destinationPlace}
                placesToFrame={placesToFrame}
                onRouteCalculated={setRouteSummary}
                onRouteError={setRouteError}
                onRouteLoading={setRouteLoading}
              />
            </GoogleMap>
          )}
        </div>
      </div>
    </section>
  );
};

/* ============================================================================
   5. PUBLIC PROVIDER-WRAPPED COMPONENT
   ============================================================================ */
export const SpmpGoogleMapsHub: React.FC<MapsInnerProps> = (props) => {
  const { lang } = useSpmp();
  const apiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || "";

  if (!apiKey) {
    return (
      <section className="spmp-card rounded-2xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-3">
        <Compass className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
        <div>
          <p className="font-bold text-slate-900 dark:text-white">
            {tr(
              lang,
              "خدمة الخرائط ومسارات التوصيل (Google Maps Platform)",
              "Google Maps Store Locator & Delivery Routing"
            )}
          </p>
          <p className="text-slate-500 dark:text-slate-400">
            {tr(
              lang,
              "أضف المفتاح VITE_GOOGLE_MAPS_API_KEY لتفعيل الخريطة التفاعلية وحساب المسارات.",
              "Configure VITE_GOOGLE_MAPS_API_KEY to activate live interactive maps and route calculation."
            )}
          </p>
        </div>
      </section>
    );
  }

  return (
    <APIProvider
      apiKey={apiKey}
      language={lang === "ar" ? "ar" : "en"}
      region="YE"
    >
      <SpmpMapsInner {...props} />
    </APIProvider>
  );
};
