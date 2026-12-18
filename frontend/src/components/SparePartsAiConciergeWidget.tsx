import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Cpu,
  Edit3,
  FileText,
  GraduationCap,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Paperclip,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useSpmp } from "../context/SpmpContext.tsx";
import type { ShellId } from "../types/spmp.ts";
import { getAuthToken } from "../utils/authSession.ts";

type ArabicAccentId = "msa" | "ye-sanaani" | "ye-adeni" | "ye-hadhrami" | "ye-taizzi";
type SpeechLang = "ar" | "en";

interface AccentProfile {
  id: ArabicAccentId;
  shortAr: string;
  shortEn: string;
  isYemeni: boolean;
  locale: string;
  rate: number;
  pitch: number;
  slangHint?: string;
}

interface FollowUpChip {
  labelEn: string;
  labelAr: string;
  promptEn: string;
  promptAr: string;
  accentSwitch?: ArabicAccentId;
  subagent?: string;
}

interface ActionChip {
  id: string;
  kind: "open_screen" | "prefill_draft" | "next_step";
  labelAr: string;
  labelEn: string;
  targetShell?: ShellId;
  promptAr?: string;
  promptEn?: string;
}

interface ExecutionTrace {
  intent: string;
  subagent: string;
  subagentLabelAr: string;
  subagentLabelEn: string;
  targetRouteOrModal: string;
  safetyTier: string;
  identityScope: string;
  workspaceScope: string;
}

interface ContextEnvelope {
  actorType: string;
  displayRoleAr: string;
  displayRoleEn: string;
  workspaceLabel: string;
  activeScreen: string;
  badgeAr: string;
  badgeEn: string;
}

interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
}

interface SparePartsConfirmationGate {
  required: boolean;
  intent: string;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  summaryEn: string;
  targetShell: ShellId;
  safetyTier: string;
  fields: Array<{ labelAr: string; labelEn: string; value: string }>;
  originalText: string;
  source: "voice" | "chat" | "server";
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

const getSpeechRecognitionCtor = (): (new () => BrowserSpeechRecognition) | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
};

const SPMP_WRITE_GATE_PATTERNS: Array<{
  intent: string;
  regex: RegExp;
  titleAr: string;
  titleEn: string;
  targetShell: ShellId;
}> = [
  {
    intent: "submit_rfq",
    regex: /(?:أرسل|ارسل|أنشئ|انشئ|قدّم|قدم|اعمل)\s+(?:طلب\s+)?(?:تسعير(?:ة|ه)?|rfq)|(?:submit|create|send|post)\s+(?:an?\s+)?rfq/i,
    titleAr: "بوابة تأكيد طلب التسعيرة (RFQ)",
    titleEn: "RFQ Submission Confirmation Gate",
    targetShell: "marketplace",
  },
  {
    intent: "update_stock",
    regex: /(?:عدّل|عدل|حدّث|حدث|أضف|اضف|غيّر|غير)\s+(?:المخزون|الكمية|كمية|القطعة|قطعة)|(?:update|adjust|modify|set)\s+(?:the\s+)?(?:stock|inventory|qty|quantity)|add\s+(?:a\s+)?part/i,
    titleAr: "بوابة تأكيد تعديل المخزون والقطع",
    titleEn: "Inventory & Stock Update Confirmation Gate",
    targetShell: "workspace",
  },
  {
    intent: "draft_invoice_or_order",
    regex: /(?:أصدر|اصدر|أنشئ|انشئ|سجّل|سجل|رحّل|رحل|أكد|اكد)\s+(?:فاتورة|فاتوره|طلب|قيد|دفعة|دفعه)|(?:issue|create|draft|confirm|post)\s+(?:an?\s+)?(?:invoice|order|journal|payment)/i,
    titleAr: "بوابة تأكيد الطلبات والفواتير والقيود",
    titleEn: "Order / Invoice / Ledger Confirmation Gate",
    targetShell: "workspace",
  },
  {
    intent: "mutate_webhook_or_domain",
    regex: /(?:اربط|فك\s*ربط)\s+(?:نطاق|دومين)|(?:احذف|دور|دوّر|أنشئ|انشئ)\s+(?:ويب\s*هوك|مفتاح)|(?:link|unlink)\s+(?:custom\s+)?domain|(?:delete|rotate|create)\s+(?:a\s+)?webhook/i,
    titleAr: "بوابة تأكيد النطاق المخصص والويب هوك",
    titleEn: "Custom Domain / Webhook Confirmation Gate",
    targetShell: "workspace",
  },
];

const detectClientWriteGate = (
  text: string,
  workspaceLabel: string,
  roleLabel: string,
  source: "voice" | "chat"
): SparePartsConfirmationGate | null => {
  const clean = text.trim();
  if (!clean) return null;
  for (const rule of SPMP_WRITE_GATE_PATTERNS) {
    if (rule.regex.test(clean)) {
      return {
        required: true,
        intent: rule.intent,
        titleAr: rule.titleAr,
        titleEn: rule.titleEn,
        summaryAr: `تم رصد أمر كتابة/تشغيل عبر ${source === "voice" ? "الصوت" : "المحادثة"} داخل (${workspaceLabel}): «${clean.slice(0, 180)}». لن يتم إرسال RFQ أو تعديل المخزون أو الفواتير قبل تأكيدك الصريح والتحقق من رقم الشاصي (VIN) و OEM.`,
        summaryEn: `Detected ${source} write/operational command in (${workspaceLabel}): "${clean.slice(0, 180)}". No RFQ, stock update, or invoice mutation will be committed without your explicit confirmation and VIN/OEM check.`,
        targetShell: rule.targetShell,
        safetyTier: "confirmation_required",
        fields: [
          { labelAr: "الأمر المستخرج", labelEn: "Extracted Intent", value: rule.intent },
          { labelAr: "المتجر / مساحة العمل", labelEn: "Store / Workspace", value: workspaceLabel },
          { labelAr: "الدور", labelEn: "Role", value: roleLabel },
        ],
        originalText: clean,
        source,
      };
    }
  }
  return null;
};

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  attachments?: Array<{ name: string; mimeType: string; dataUrl: string }>;
  subagent?: string;
  subagentLabelAr?: string;
  subagentLabelEn?: string;
  followUpChips?: FollowUpChip[];
  actionChips?: ActionChip[];
  executionTrace?: ExecutionTrace;
  voiceAudioDataUrl?: string;
  voiceAudioAccent?: ArabicAccentId;
}

let clientIdSeq = 0;
const nextClientId = (prefix: string) => `${prefix}_${++clientIdSeq}`;

const ACCENT_STORAGE_KEY = "spareparts_ye_ai_concierge_accent";
const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const ACCENT_ORDER: ArabicAccentId[] = [
  "msa",
  "ye-sanaani",
  "ye-adeni",
  "ye-hadhrami",
  "ye-taizzi",
];

const ACCENT_PROFILES: Record<ArabicAccentId, AccentProfile> = {
  msa: { id: "msa", shortAr: "فصحى (معتدل)", shortEn: "MSA", isYemeni: false, locale: "ar-SA", rate: 1.0, pitch: 1.0 },
  "ye-sanaani": {
    id: "ye-sanaani",
    shortAr: "يمني · صنعاني",
    shortEn: "Yemeni · Sana'ani",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.95,
    pitch: 0.97,
    slangHint: "Use light, warm, business-appropriate Sana'ani Yemeni phrasing while keeping part-number and fitment details clear.",
  },
  "ye-adeni": {
    id: "ye-adeni",
    shortAr: "يمني · عدني",
    shortEn: "Yemeni · Adeni",
    isYemeni: true,
    locale: "ar-YE",
    rate: 1.02,
    pitch: 1.04,
    slangHint: "Use light, friendly Adeni Yemeni phrasing while keeping auto-parts guidance clear.",
  },
  "ye-hadhrami": {
    id: "ye-hadhrami",
    shortAr: "يمني · حضرمي",
    shortEn: "Yemeni · Hadhrami",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.96,
    pitch: 0.98,
    slangHint: "Use light, courteous Hadhrami Yemeni phrasing while keeping parts details clear.",
  },
  "ye-taizzi": {
    id: "ye-taizzi",
    shortAr: "يمني · تعزي",
    shortEn: "Yemeni · Ta'izzi",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.99,
    pitch: 1.02,
    slangHint: "Use light, approachable Ta'izzi Yemeni phrasing while keeping parts details clear.",
  },
};

const STARTER_CHIPS: FollowUpChip[] = [
  {
    labelEn: "Teacher AI walkthrough",
    labelAr: "جولة المعلم الذكي خطوة بخطوة",
    promptEn: "Walk me step by step through VIN lookup, multi-store RFQs, or onboarding a spare parts store.",
    promptAr: "علّمني خطوة بخطوة كيف أستخدم SpareParts-YE للبحث بالشاصي وطلبات التسعيرة أو تسجيل متجر.",
    subagent: "teacher_ai",
  },
  {
    labelEn: "VIN & fitment check",
    labelAr: "فحص رقم الشاصي والتوافق",
    promptEn: "How do I verify VIN, OEM part numbers, and part photos before checkout?",
    promptAr: "كيف أتحقق من رقم الشاصي (VIN) ورقم OEM وصور القطعة قبل إتمام الطلب؟",
    subagent: "fitment_caveat",
  },
  {
    labelEn: "Ask in Yemeni Arabic",
    labelAr: "تحدث باللهجة الصنعانية",
    promptEn: "كلّمني باللهجة الصنعانية واشرح لي كيف ألاقي قطعة غيار أصلية لسيارتي عبر المنصة.",
    promptAr: "كلّمني باللهجة الصنعانية واشرح لي كيف ألاقي قطعة غيار أصلية لسيارتي عبر المنصة.",
    accentSwitch: "ye-sanaani",
  },
];

const isSpeechSupported = () =>
  typeof window !== "undefined" &&
  "speechSynthesis" in window &&
  typeof SpeechSynthesisUtterance !== "undefined";

const readStoredAccent = (): ArabicAccentId => {
  if (typeof window === "undefined") return "ye-sanaani";
  try {
    const raw = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if (raw && raw in ACCENT_PROFILES) return raw as ArabicAccentId;
  } catch {
    // ignore
  }
  return "ye-sanaani";
};

const sanitizeForSpeech = (raw: string) =>
  raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#]+/g, " ")
    .replace(/[ \t\r]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

const detectLang = (text: string, fallback: SpeechLang): SpeechLang => {
  const ar = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const en = (text.match(/[A-Za-z]/g) || []).length;
  if (ar > 0 && (ar >= en * 0.5 || ar >= 4)) return "ar";
  if (en > 0) return "en";
  return fallback;
};

const splitSpeechSegments = (raw: string, fallback: SpeechLang) => {
  const cleaned = sanitizeForSpeech(raw);
  if (!cleaned) return [] as Array<{ text: string; lang: SpeechLang }>;
  const pieces = cleaned
    .split(/(?<=[.!?؟])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: Array<{ text: string; lang: SpeechLang }> = [];
  for (const piece of pieces) {
    let rem = piece;
    while (rem.length > 220) {
      const slice = rem.slice(0, 220);
      const cut = Math.max(slice.lastIndexOf("،"), slice.lastIndexOf(","), slice.lastIndexOf(" "));
      const idx = cut > 80 ? cut + 1 : 220;
      const chunk = rem.slice(0, idx).trim();
      if (chunk) out.push({ text: chunk, lang: detectLang(chunk, fallback) });
      rem = rem.slice(idx).trim();
    }
    if (rem) out.push({ text: rem, lang: detectLang(rem, fallback) });
  }
  return out;
};

const loadVoices = (timeoutMs = 600): Promise<SpeechSynthesisVoice[]> => {
  if (!isSpeechSupported()) return Promise.resolve([]);
  const synth = window.speechSynthesis;
  const existing = synth.getVoices();
  if (existing.length > 0) return Promise.resolve(existing);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      synth.removeEventListener?.("voiceschanged", finish);
      resolve(synth.getVoices());
    };
    const timer = window.setTimeout(finish, timeoutMs);
    synth.addEventListener?.("voiceschanged", finish);
  });
};

const pickVoice = (voices: SpeechSynthesisVoice[], lang: SpeechLang): SpeechSynthesisVoice | null => {
  const norm = (s: string) => s.replace("_", "-").toLowerCase();
  const matching = voices.filter((v) => norm(v.lang).startsWith(lang));
  if (!matching.length) return null;
  const prefs =
    lang === "ar"
      ? ["ar-ye", "ar-sa", "ar-om", "ar-ae", "ar-kw", "ar-qa", "ar-bh"]
      : ["en-us", "en-gb"];
  for (const p of prefs) {
    const found = matching.find((v) => norm(v.lang) === p);
    if (found) return found;
  }
  return matching.find((v) => v.default) || matching[0];
};

const renderInline = (text: string): React.ReactNode[] =>
  text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={i} className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10 font-mono text-[0.88em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });

const renderFormatted = (text: string): React.ReactNode => {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let paras: string[] = [];
  let bullets: string[] = [];
  const flushP = (k: string) => {
    if (!paras.length) return;
    const c = paras.join("\n").trim();
    paras = [];
    if (c) {
      blocks.push(
        <p key={k} dir="auto" style={{ unicodeBidi: "plaintext" }} className="whitespace-pre-wrap break-words leading-relaxed">
          {renderInline(c)}
        </p>
      );
    }
  };
  const flushB = (k: string) => {
    if (!bullets.length) return;
    const items = [...bullets];
    bullets = [];
    blocks.push(
      <ul key={k} className="list-disc ps-4 space-y-1 marker:text-emerald-600 dark:marker:text-emerald-400">
        {items.map((it, idx) => (
          <li key={idx} dir="auto" style={{ unicodeBidi: "plaintext" }} className="break-words leading-relaxed">
            {renderInline(it)}
          </li>
        ))}
      </ul>
    );
  };
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (!t) {
      flushP(`p_${idx}`);
      flushB(`b_${idx}`);
      return;
    }
    const m = t.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (m) {
      flushP(`p_${idx}`);
      bullets.push(m[1]);
    } else {
      flushB(`b_${idx}`);
      paras.push(line);
    }
  });
  flushP("p_end");
  flushB("b_end");
  return <div className="space-y-1.5">{blocks}</div>;
};

export const SparePartsAiConciergeWidget: React.FC<{ uiLang: "ar" | "en" }> = ({ uiLang: initialLang }) => {
  const { activeShell, activeStoreSlug, navigateTo, currentUser } = useSpmp();
  const [open, setOpen] = useState(false);
  const [teacherMode, setTeacherMode] = useState(false);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [contextEnvelope, setContextEnvelope] = useState<ContextEnvelope | null>(null);
  const [uiLang, setUiLang] = useState<"ar" | "en">(initialLang || "ar");
  const isAr = uiLang === "ar";
  const [selectedAccent, setSelectedAccent] = useState<ArabicAccentId>(() => readStoredAccent());
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome_spmp",
      role: "assistant",
      text: "أهلاً بك في **المساعد الذكي والمعلم التفاعلي لمنصة SpareParts-YE** لقطع غيار السيارات والمعدات. كيف أساعدك اليوم؟",
      subagent: "teacher_ai",
      subagentLabelAr: "المعلم الذكي",
      subagentLabelEn: "Teacher AI",
      followUpChips: STARTER_CHIPS,
    },
  ]);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingTtsId, setLoadingTtsId] = useState<string | null>(null);
  const [voiceUnavailable, setVoiceUnavailable] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [autoSendVoice, setAutoSendVoice] = useState(false);
  const [pendingGate, setPendingGate] = useState<SparePartsConfirmationGate | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechRecognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const voiceTranscriptRef = useRef("");
  const backendTtsUnavailableRef = useRef(false);
  const sessionRef = useRef(0);

  useEffect(() => {
    setUiLang(initialLang || "ar");
  }, [initialLang]);

  const buildAuthHeaders = useCallback((json = false): Record<string, string> => {
    const h: Record<string, string> = {};
    if (json) h["Content-Type"] = "application/json";
    const tok = getAuthToken();
    if (tok) h.Authorization = `Bearer ${tok}`;
    return h;
  }, []);

  const refreshContextEnvelope = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        screen: activeShell || "landing",
        lang: uiLang,
        accent: selectedAccent,
      });
      if (activeStoreSlug) params.set("storeSlug", activeStoreSlug);
      const res = await fetch(`/api/ai/context?${params.toString()}`, {
        headers: buildAuthHeaders(false),
        credentials: "include",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        contextEnvelope?: ContextEnvelope;
        followUpChips?: FollowUpChip[];
        actionChips?: ActionChip[];
      };
      if (data.contextEnvelope) {
        setContextEnvelope(data.contextEnvelope);
        if (Array.isArray(data.followUpChips) && data.followUpChips.length > 0) {
          setMessages((prev) => {
            if (!prev.length) return prev;
            const last = prev[prev.length - 1];
            if (last.role !== "assistant") return prev;
            return [
              ...prev.slice(0, -1),
              {
                ...last,
                followUpChips: data.followUpChips!.slice(0, 3),
                actionChips: data.actionChips?.slice(0, 3) ?? last.actionChips,
              },
            ];
          });
        }
      }
    } catch {
      // ignore
    }
  }, [activeShell, activeStoreSlug, uiLang, selectedAccent, currentUser, buildAuthHeaders]);

  useEffect(() => {
    void refreshContextEnvelope();
  }, [refreshContextEnvelope]);

  useEffect(() => {
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, selectedAccent);
    } catch {
      // ignore
    }
  }, [selectedAccent]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending, open]);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      activeAudioRef.current?.pause();
      if (isSpeechSupported()) window.speechSynthesis.cancel();
      if (speechRecognitionRef.current) {
        try {
          speechRecognitionRef.current.abort();
        } catch {
          // ignore
        }
        speechRecognitionRef.current = null;
      }
    };
  }, []);

  const stopSpeech = () => {
    sessionRef.current += 1;
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current = null;
    }
    if (isSpeechSupported()) window.speechSynthesis.cancel();
    setSpeakingId(null);
  };

  const speakBrowser = async (msgId: string, text: string): Promise<boolean> => {
    if (!isSpeechSupported()) {
      setVoiceUnavailable(true);
      return false;
    }
    const segs = splitSpeechSegments(text, isAr ? "ar" : "en");
    if (!segs.length) return false;
    const sid = ++sessionRef.current;
    const synth = window.speechSynthesis;
    let voices = synth.getVoices();
    if (!voices.length) voices = await loadVoices(600);
    if (sessionRef.current !== sid) return false;
    synth.cancel();
    setSpeakingId(msgId);
    setNotice(null);

    const profile = ACCENT_PROFILES[selectedAccent];
    const run = (idx: number) => {
      if (sessionRef.current !== sid) return;
      if (idx >= segs.length) {
        setSpeakingId(null);
        return;
      }
      const seg = segs[idx];
      const u = new SpeechSynthesisUtterance(seg.text);
      const voice = pickVoice(voices, seg.lang);
      if (seg.lang === "ar") {
        u.lang = voice?.lang || profile.locale;
        u.rate = profile.rate;
        u.pitch = profile.pitch;
      } else {
        u.lang = voice?.lang || "en-US";
        u.rate = 1.0;
        u.pitch = 1.0;
      }
      if (voice) u.voice = voice;
      u.onend = () => {
        if (sessionRef.current !== sid) return;
        if (idx + 1 < segs.length) run(idx + 1);
        else setSpeakingId(null);
      };
      u.onerror = () => {
        if (sessionRef.current !== sid) return;
        setSpeakingId(null);
      };
      synth.speak(u);
    };
    run(0);
    return true;
  };

  const handleSpeak = async (msg: ChatMessage) => {
    if (speakingId === msg.id) {
      stopSpeech();
      return;
    }
    stopSpeech();
    setNotice(null);

    const playUrl = (url: string) => {
      const a = new Audio(url);
      activeAudioRef.current = a;
      setSpeakingId(msg.id);
      a.onended = () => setSpeakingId(null);
      a.onerror = () => setSpeakingId(null);
      void a.play().catch(() => setSpeakingId(null));
    };

    if (msg.voiceAudioDataUrl && msg.voiceAudioAccent === selectedAccent) {
      playUrl(msg.voiceAudioDataUrl);
      return;
    }

    if (!backendTtsUnavailableRef.current) {
      const profile = ACCENT_PROFILES[selectedAccent];
      setLoadingTtsId(msg.id);
      try {
        const res = await fetch("/api/ai/concierge-tts", {
          method: "POST",
          headers: buildAuthHeaders(true),
          body: JSON.stringify({
            text: sanitizeForSpeech(msg.text).slice(0, 950),
            voice: "Kore",
            accent: selectedAccent,
            ...(profile.isYemeni ? { locale: "ar-YE" } : {}),
          }),
        });
        if (res.status === 404 || res.status === 501 || res.status === 503) {
          backendTtsUnavailableRef.current = true;
        }
        const data = (await res.json().catch(() => ({}))) as { audioDataUrl?: string };
        if (res.ok && data.audioDataUrl) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.id
                ? { ...m, voiceAudioDataUrl: data.audioDataUrl, voiceAudioAccent: selectedAccent }
                : m
            )
          );
          playUrl(data.audioDataUrl);
          return;
        }
      } catch {
        // fallback to speechSynthesis
      } finally {
        setLoadingTtsId(null);
      }
    }

    const ok = await speakBrowser(msg.id, msg.text);
    if (!ok) setVoiceUnavailable(true);
  };

  const handleAttach = (files: FileList | null) => {
    if (!files?.length) return;
    setNotice(null);
    Array.from(files)
      .slice(0, Math.max(0, 2 - attachments.length))
      .forEach((file) => {
        if (!ALLOWED_MIMES.has(file.type)) {
          setNotice(isAr ? "يُسمح فقط بملفات الصور أو PDF." : "Only JPG, PNG, WebP images or PDF files are supported.");
          return;
        }
        if (file.size > MAX_ATTACHMENT_BYTES) {
          setNotice(isAr ? `الملف "${file.name}" يتجاوز 5 ميجابايت.` : `File "${file.name}" exceeds 5MB.`);
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = typeof reader.result === "string" ? reader.result : "";
          if (!dataUrl) return;
          setAttachments((prev) =>
            [...prev, { id: nextClientId("att"), name: file.name, mimeType: file.type, dataUrl }].slice(0, 2)
          );
        };
        reader.readAsDataURL(file);
      });
  };

  const handleActionChip = (chip: ActionChip) => {
    if (chip.kind === "open_screen" && chip.targetShell) {
      navigateTo(chip.targetShell, activeStoreSlug || undefined);
      setNotice(isAr ? `تم فتح: ${chip.labelAr}` : `Opened: ${chip.labelEn}`);
      return;
    }
    const prompt = isAr ? chip.promptAr || chip.labelAr : chip.promptEn || chip.labelEn;
    void handleSend(prompt, undefined, chip.kind === "next_step" ? "teacher_ai" : undefined);
  };

  const handleVoiceTranscript = (transcript: string) => {
    const clean = transcript.trim();
    if (!clean) return;
    const wsLabel = contextEnvelope?.workspaceLabel || activeStoreSlug || "SpareParts-YE";
    const roleLabel = contextEnvelope
      ? isAr
        ? contextEnvelope.displayRoleAr
        : contextEnvelope.displayRoleEn
      : isAr
      ? "زائر"
      : "Visitor";
    const writeGate = detectClientWriteGate(clean, wsLabel, roleLabel, "voice");
    if (writeGate) {
      setInput(clean);
      setPendingGate(writeGate);
      setNotice(
        isAr
          ? "تم إيقاف الإرسال الصوتي التلقائي وفتح بوابة تأكيد الأوامر الصوتية والقيود."
          : "Auto-send paused for safety. Please review the Voice Confirmation Gate before proceeding."
      );
      return;
    }
    if (autoSendVoice) {
      void handleSend(clean);
    } else {
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${clean}` : clean));
      setNotice(
        isAr
          ? "تم تفريغ الصوت في مربع الإدخال — راجعه ثم اضغط إرسال."
          : "Voice transcribed into the composer — review and press Send."
      );
    }
  };

  const handleToggleVoiceInput = () => {
    setNotice(null);
    if (isListening && speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.stop();
      } catch {
        // ignore
      }
      setIsListening(false);
      return;
    }

    const SpeechRecCtor = getSpeechRecognitionCtor();
    if (!SpeechRecCtor) {
      setNotice(
        isAr
          ? "الإدخال الصوتي المباشر (Web Speech API) غير مدعوم في هذا المتصفح — يمكنك الكتابة أو تصوير القطعة."
          : "Live voice input (Web Speech API) is not supported in this browser — you can type or snap a part photo."
      );
      return;
    }

    try {
      const recognition = new SpeechRecCtor();
      recognition.lang = isAr ? "ar-YE" : "en-US";
      recognition.continuous = false;
      recognition.interimResults = true;
      voiceTranscriptRef.current = "";
      setInterimTranscript("");

      recognition.onstart = () => {
        setIsListening(true);
      };
      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        let finalPart = "";
        let interimPart = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const res = event.results[i];
          const chunk = res?.[0]?.transcript || "";
          if (res?.isFinal) finalPart += chunk;
          else interimPart += chunk;
        }
        if (finalPart) {
          voiceTranscriptRef.current = `${voiceTranscriptRef.current} ${finalPart}`.trim();
        }
        setInterimTranscript(interimPart || voiceTranscriptRef.current);
      };
      recognition.onerror = (ev: SpeechRecognitionErrorEventLike) => {
        setIsListening(false);
        setInterimTranscript("");
        if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
          setNotice(
            isAr
              ? "تم رفض إذن الميكروفون. فعّل إذن الصوت في المتصفح أو واصل المحادثة كتابياً."
              : "Microphone permission was denied. Enable mic access in your browser or type your question."
          );
        } else if (ev.error !== "no-speech" && ev.error !== "aborted") {
          setNotice(
            isAr
              ? "تعذر التقاط الصوت حالياً — جرّب مرة أخرى أو اكتب سؤالك."
              : "Voice recognition encountered an issue — please retry or type your message."
          );
        }
      };
      recognition.onend = () => {
        setIsListening(false);
        const captured = voiceTranscriptRef.current.trim();
        voiceTranscriptRef.current = "";
        setInterimTranscript("");
        if (captured) handleVoiceTranscript(captured);
      };

      speechRecognitionRef.current = recognition;
      recognition.start();
    } catch {
      setIsListening(false);
      setNotice(
        isAr
          ? "تعذر بدء الميكروفون حالياً. يمكنك المتابعة كتابياً."
          : "Could not start the microphone right now. You can continue by typing."
      );
    }
  };

  const handleSend = async (
    overrideText?: string,
    accentOverride?: ArabicAccentId,
    subagentOverride?: string,
    options?: { bypassClientGate?: boolean }
  ) => {
    const query = (overrideText ?? input).trim();
    const pendingAtts = [...attachments];
    if (!query && pendingAtts.length === 0) return;
    if (isSending) return;

    if (!options?.bypassClientGate && query) {
      const wsLabel = contextEnvelope?.workspaceLabel || activeStoreSlug || "SpareParts-YE";
      const roleLabel = contextEnvelope
        ? isAr
          ? contextEnvelope.displayRoleAr
          : contextEnvelope.displayRoleEn
        : isAr
        ? "زائر"
        : "Visitor";
      const clientGate = detectClientWriteGate(query, wsLabel, roleLabel, "chat");
      if (clientGate) {
        setPendingGate(clientGate);
        return;
      }
    }

    const effectiveAccent = accentOverride ?? selectedAccent;
    if (accentOverride && accentOverride !== selectedAccent) setSelectedAccent(accentOverride);

    setNotice(null);
    setInput("");
    setAttachments([]);

    const userMsg: ChatMessage = {
      id: nextClientId("u"),
      role: "user",
      text: query || (isAr ? "تحليل صورة القطعة المرفقة." : "Analyze attached part image."),
      attachments: pendingAtts.map((a) => ({ name: a.name, mimeType: a.mimeType, dataUrl: a.dataUrl })),
    };

    const historyPayload = messages.slice(-12).map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, userMsg]);
    setIsSending(true);

    try {
      const profile = ACCENT_PROFILES[effectiveAccent];
      const res = await fetch("/api/ai/concierge-chat", {
        method: "POST",
        headers: buildAuthHeaders(true),
        credentials: "include",
        body: JSON.stringify({
          message: query,
          uiLang,
          voiceAccent: effectiveAccent,
          activeScreen: activeShell,
          storeSlug: activeStoreSlug || undefined,
          teacherMode: teacherMode || subagentOverride === "teacher_ai",
          subagent: subagentOverride,
          ...(profile.isYemeni ? { accentLocale: profile.locale, slangHint: profile.slangHint } : {}),
          history: historyPayload,
          attachments: pendingAtts.map((a) => ({ name: a.name, mimeType: a.mimeType, dataUrl: a.dataUrl })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        subagent?: string;
        subagentLabelAr?: string;
        subagentLabelEn?: string;
        followUpChips?: FollowUpChip[];
        actionChips?: ActionChip[];
        executionTrace?: ExecutionTrace;
        confirmationGate?: {
          required?: boolean;
          intent?: string;
          titleAr?: string;
          titleEn?: string;
          summaryAr?: string;
          summaryEn?: string;
          targetShell?: ShellId;
          safetyTier?: string;
          fields?: Array<{ labelAr: string; labelEn: string; value: string }>;
        } | null;
        contextEnvelope?: ContextEnvelope;
      };
      if (data.contextEnvelope) setContextEnvelope(data.contextEnvelope);
      if (data.confirmationGate?.required) {
        setPendingGate({
          required: true,
          intent: data.confirmationGate.intent || "write_action",
          titleAr: data.confirmationGate.titleAr || "بوابة تأكيد الأوامر الصوتية والقيود",
          titleEn: data.confirmationGate.titleEn || "Voice & Action Confirmation Gate",
          summaryAr: data.confirmationGate.summaryAr || "",
          summaryEn: data.confirmationGate.summaryEn || "",
          targetShell: (data.confirmationGate.targetShell || "workspace") as ShellId,
          safetyTier: data.confirmationGate.safetyTier || "confirmation_required",
          fields: Array.isArray(data.confirmationGate.fields) ? data.confirmationGate.fields : [],
          originalText: query,
          source: "server",
        });
      }
      setMessages((prev) => [
        ...prev,
        {
          id: nextClientId("a"),
          role: "assistant",
          text:
            data.reply ||
            (isAr ? "عذراً، لم أتمكن من صياغة الرد الآن." : "Sorry, I couldn't generate a reply right now."),
          subagent: data.subagent,
          subagentLabelAr: data.subagentLabelAr,
          subagentLabelEn: data.subagentLabelEn,
          followUpChips:
            Array.isArray(data.followUpChips) && data.followUpChips.length > 0
              ? data.followUpChips.slice(0, 3)
              : STARTER_CHIPS,
          actionChips: Array.isArray(data.actionChips) ? data.actionChips.slice(0, 3) : undefined,
          executionTrace: data.executionTrace,
        },
      ]);
    } catch {
      setNotice(isAr ? "تعذر الاتصال بالمساعد حالياً." : "Unable to reach the assistant right now.");
    } finally {
      setIsSending(false);
    }
  };

  const liveBadgeText = contextEnvelope
    ? isAr
      ? contextEnvelope.badgeAr
      : contextEnvelope.badgeEn
    : isAr
    ? `زائر · ${activeStoreSlug || "SpareParts-YE"} · ${activeShell}`
    : `Visitor · ${activeStoreSlug || "SpareParts-YE"} · ${activeShell}`;

  return (
    <div
      data-testid="spareparts-unified-ai-widget"
      className="print:hidden fixed bottom-5 start-5 z-[60]"
      dir={isAr ? "rtl" : "ltr"}
    >
      {!open ? (
        <button
          type="button"
          data-testid="spareparts-unified-ai-launcher"
          onClick={() => setOpen(true)}
          aria-label={isAr ? "فتح المساعد الذكي والمعلم لـ SpareParts-YE" : "Open SpareParts-YE Unified AI & Teacher"}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xl border border-emerald-500/40 transition-all"
        >
          <Sparkles className="w-4 h-4" />
          <span>{isAr ? "المساعد الذكي · المعلم" : "AI Assistant · Teacher"}</span>
        </button>
      ) : (
        <div
          data-testid="spareparts-unified-ai-drawer"
          className="w-[min(92vw,410px)] h-[min(80vh,610px)] rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
        >
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <MessageSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                <h2 className="text-xs font-bold truncate">
                  {isAr ? "المساعد الذكي · SpareParts-YE" : "SpareParts-YE Unified AI"}
                </h2>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <select
                  value={selectedAccent}
                  onChange={(e) => setSelectedAccent(e.target.value as ArabicAccentId)}
                  aria-label={isAr ? "اللهجة الصوتية" : "Voice accent"}
                  className="max-w-[106px] truncate px-1.5 py-1 text-[10px] font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md"
                >
                  {ACCENT_ORDER.map((id) => (
                    <option key={id} value={id}>
                      {isAr ? ACCENT_PROFILES[id].shortAr : ACCENT_PROFILES[id].shortEn}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setUiLang((l) => (l === "ar" ? "en" : "ar"))}
                  className="px-2 py-1 text-[10px] font-semibold rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100"
                >
                  {isAr ? "EN" : "عربي"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopSpeech();
                    setOpen(false);
                  }}
                  aria-label={isAr ? "إغلاق" : "Close"}
                  className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span
                data-testid="spareparts-ai-context-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-[10px] font-semibold text-emerald-800 dark:text-emerald-200 truncate"
                title={liveBadgeText}
              >
                <ShieldCheck className="w-3 h-3 shrink-0" />
                <span className="truncate">{liveBadgeText}</span>
              </span>
              <button
                type="button"
                data-testid="spareparts-ai-teacher-toggle"
                onClick={() => {
                  const next = !teacherMode;
                  setTeacherMode(next);
                  if (next) {
                    void handleSend(
                      isAr
                        ? "علّمني خطوة بخطوة البحث برقم الشاصي وفحص التوافق ورفع صور القطع."
                        : "Teach me step by step how to run VIN lookup, fitment checks, and upload part media.",
                      undefined,
                      "teacher_ai"
                    );
                  }
                }}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 transition-colors ${
                  teacherMode
                    ? "bg-amber-500 text-slate-950 border-amber-500"
                    : "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700 hover:bg-amber-100"
                }`}
              >
                <GraduationCap className="w-3 h-3" />
                <span>{isAr ? "المعلم الذكي" : "Teacher AI"}</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              const isLatest = msg.id === messages[messages.length - 1]?.id;
              return (
                <div key={msg.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}>
                  <div
                    className={`max-w-[92%] rounded-xl px-3.5 py-2.5 ${
                      isUser
                        ? "bg-emerald-700 text-white"
                        : "bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700/80"
                    }`}
                  >
                    {!isUser && (
                      <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-slate-200/70 dark:border-slate-700/70 text-[10px] text-slate-500 dark:text-slate-400">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                          {msg.subagent === "teacher_ai" && <GraduationCap className="w-3 h-3 text-amber-600" />}
                          <span>
                            {isAr ? msg.subagentLabelAr || "المساعد الذكي" : msg.subagentLabelEn || "SpareParts-YE AI"}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleSpeak(msg)}
                          disabled={loadingTtsId === msg.id || voiceUnavailable}
                          className="inline-flex items-center gap-1 hover:text-emerald-700 disabled:opacity-50"
                        >
                          {loadingTtsId === msg.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : voiceUnavailable ? (
                            <VolumeX className="w-3 h-3" />
                          ) : speakingId === msg.id ? (
                            <Square className="w-2.5 h-2.5 fill-current" />
                          ) : (
                            <Volume2 className="w-3 h-3" />
                          )}
                          <span>
                            {voiceUnavailable
                              ? isAr ? "الصوت غير متاح" : "Voice unavailable"
                              : speakingId === msg.id
                              ? isAr ? "إيقاف" : "Stop"
                              : isAr ? "استماع" : "Listen"}
                          </span>
                        </button>
                      </div>
                    )}
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {msg.attachments.map((att, idx) =>
                          att.mimeType.startsWith("image/") ? (
                            <img
                              key={idx}
                              src={att.dataUrl}
                              alt={att.name}
                              className="w-20 h-16 object-cover rounded-lg border border-white/25"
                            />
                          ) : (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/15 text-[10px]"
                            >
                              <FileText className="w-3 h-3" />
                              <span className="truncate max-w-[120px]">{att.name}</span>
                            </span>
                          )
                        )}
                      </div>
                    )}
                    <div dir="auto" style={{ unicodeBidi: "plaintext" }}>
                      {renderFormatted(msg.text)}
                    </div>

                    {!isUser && msg.executionTrace && (
                      <div className="mt-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTraces((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                          }
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                          {expandedTraces[msg.id] ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          <Cpu className="w-3 h-3" />
                          <span>{isAr ? "تتبع الاستدلال والتنفيذ" : "Reasoning / Execution Trace"}</span>
                        </button>
                        {expandedTraces[msg.id] && (
                          <div className="mt-1.5 p-2 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 text-[10px] font-mono space-y-0.5 text-slate-600 dark:text-slate-300">
                            <div>Intent: {msg.executionTrace.intent}</div>
                            <div>Subagent: {isAr ? msg.executionTrace.subagentLabelAr : msg.executionTrace.subagentLabelEn}</div>
                            <div>Target: {msg.executionTrace.targetRouteOrModal}</div>
                            <div>Safety: {msg.executionTrace.safetyTier}</div>
                            <div>Identity: {msg.executionTrace.identityScope}</div>
                            <div>Workspace: {msg.executionTrace.workspaceScope}</div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {!isUser && !isSending && isLatest && msg.actionChips && msg.actionChips.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[94%]">
                      {msg.actionChips.slice(0, 3).map((ac) => (
                        <button
                          key={ac.id}
                          type="button"
                          onClick={() => handleActionChip(ac)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold bg-slate-900 dark:bg-emerald-600 text-white hover:bg-emerald-800 transition-colors"
                        >
                          <Compass className="w-3 h-3" />
                          <span>{isAr ? ac.labelAr : ac.labelEn}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {!isUser && !isSending && isLatest && msg.followUpChips && msg.followUpChips.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[94%]">
                      {msg.followUpChips.slice(0, 3).map((ch, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            void handleSend(
                              isAr ? ch.promptAr : ch.promptEn,
                              ch.accentSwitch,
                              ch.subagent
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition-colors"
                        >
                          <Sparkles className="w-2.5 h-2.5 opacity-75" />
                          <span>{isAr ? ch.labelAr : ch.labelEn}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {isSending && (
              <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300">
                <Sparkles className="w-3 h-3 text-emerald-600 animate-pulse" />
                <span className="inline-flex gap-1" aria-hidden="true">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "0ms" }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "150ms" }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "300ms" }} />
                </span>
                <span>{isAr ? "يفكّر ويكتب الرد..." : "Thinking..."}</span>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {pendingGate && (
            <div
              data-testid="spareparts-voice-confirmation-gate"
              className="mx-3 mb-2 rounded-xl border-2 border-amber-400/80 dark:border-amber-500/70 bg-amber-50/95 dark:bg-amber-950/55 p-3 shadow-md space-y-2 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-amber-900 dark:text-amber-100">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <div>
                    <div className="text-[11px] font-extrabold">
                      {isAr ? "بوابة تأكيد الأوامر الصوتية والقيود" : "Voice & Action Confirmation Gate"}
                    </div>
                    <div className="text-[10px] font-semibold text-amber-800 dark:text-amber-200">
                      {isAr ? pendingGate.titleAr : pendingGate.titleEn}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPendingGate(null)}
                  className="p-0.5 rounded text-amber-700 dark:text-amber-300 hover:bg-amber-200/50"
                  aria-label={isAr ? "إغلاق بوابة التأكيد" : "Close confirmation gate"}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p
                dir="auto"
                style={{ unicodeBidi: "plaintext" }}
                className="text-[11px] text-amber-950 dark:text-amber-100 leading-relaxed"
              >
                {isAr ? pendingGate.summaryAr : pendingGate.summaryEn}
              </p>
              {pendingGate.fields.length > 0 && (
                <div className="grid grid-cols-3 gap-1 text-[10px]">
                  {pendingGate.fields.map((f, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg bg-white/85 dark:bg-slate-900/85 border border-amber-200/80 dark:border-amber-800/70 px-2 py-1"
                    >
                      <div className="text-[9px] text-amber-700 dark:text-amber-300 font-semibold truncate">
                        {isAr ? f.labelAr : f.labelEn}
                      </div>
                      <div className="font-bold text-slate-900 dark:text-slate-100 truncate">
                        {f.value}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    const gate = pendingGate;
                    setPendingGate(null);
                    navigateTo(gate.targetShell, activeStoreSlug || undefined);
                    if (gate.source !== "server" && gate.originalText) {
                      void handleSend(gate.originalText, undefined, undefined, { bypassClientGate: true });
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold transition-colors"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{isAr ? "تأكيد وفتح الشاشة" : "Confirm & Open"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInput(pendingGate.originalText);
                    setPendingGate(null);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100 text-[11px] font-semibold hover:bg-amber-100/60"
                >
                  <Edit3 className="w-3 h-3" />
                  <span>{isAr ? "تعديل" : "Edit"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingGate(null);
                    setNotice(
                      isAr
                        ? "تم إلغاء الأمر — لم يتم حفظ أو إرسال أي تعديل."
                        : "Command cancelled — no changes were submitted."
                    );
                  }}
                  className="px-2 py-1 rounded-lg text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-amber-200/40"
                >
                  {isAr ? "إلغاء" : "Cancel"}
                </button>
              </div>
            </div>
          )}

          {(isListening || interimTranscript) && (
            <div className="mx-3 mb-1.5 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-[11px] text-rose-800 dark:text-rose-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-600" />
                </span>
                <span dir="auto" style={{ unicodeBidi: "plaintext" }} className="truncate font-medium">
                  {interimTranscript || (isAr ? "جاري الاستماع (ar-YE)... تحدّث الآن" : "Listening (ar-YE / EN)...")}
                </span>
              </div>
              <button type="button" onClick={handleToggleVoiceInput} className="text-[10px] font-bold underline shrink-0">
                {isAr ? "إيقاف" : "Stop"}
              </button>
            </div>
          )}

          {notice && (
            <div className="mx-3 mb-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-300 flex items-center justify-between gap-2">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)}>
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="px-3 py-1.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-1.5 bg-slate-50 dark:bg-slate-900">
              {attachments.map((att) => (
                <span
                  key={att.id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px]"
                >
                  {att.mimeType.startsWith("image/") ? (
                    <img src={att.dataUrl} alt={att.name} className="w-4 h-4 rounded object-cover" />
                  ) : (
                    <FileText className="w-3 h-3 text-emerald-600" />
                  )}
                  <span className="truncate max-w-[110px]">{att.name}</span>
                  <button type="button" onClick={() => setAttachments((p) => p.filter((x) => x.id !== att.id))}>
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="p-2.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                handleAttach(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                handleAttach(e.target.files);
                e.target.value = "";
              }}
            />
            <div className="flex items-center justify-between gap-1.5 text-[10px]">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="spareparts-ai-camera-btn"
                  onClick={() => cameraInputRef.current?.click()}
                  title={isAr ? "تصوير قطعة غيار أو رقم OEM بالكاميرا" : "Snap part or OEM number photo"}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium"
                >
                  <Camera className="w-3 h-3 text-emerald-600" />
                  <span>{isAr ? "تصوير قطعة" : "Part Photo"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAutoSendVoice((v) => !v)}
                  title={
                    isAr
                      ? "تبديل المراجعة قبل الإرسال أو الإرسال الصوتي السريع للقراءة فقط"
                      : "Toggle review-before-send vs hands-free read-only voice send"
                  }
                  className={`px-2 py-1 rounded-md border font-medium transition-colors ${
                    autoSendVoice
                      ? "bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200"
                      : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400"
                  }`}
                >
                  {autoSendVoice
                    ? isAr ? "إرسال صوتي (قراءة)" : "Hands-free (Read)"
                    : isAr ? "مراجعة الصوت" : "Review voice"}
                </button>
              </div>
              <span className="text-slate-400">{attachments.length}/2</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label={isAr ? "إرفاق ملف" : "Attach file"}
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
              >
                <Paperclip className="w-4 h-4" />
              </button>
              <button
                type="button"
                data-testid="spareparts-ai-mic-btn"
                onClick={handleToggleVoiceInput}
                aria-label={isAr ? "إدخال صوتي (ar-YE)" : "Voice input (ar-YE)"}
                title={isAr ? "تحدث بالصوت (ar-YE / عربي / إنجليزي)" : "Speak (ar-YE / AR / EN)"}
                className={`p-2 rounded-lg border transition-colors ${
                  isListening
                    ? "bg-rose-600 border-rose-600 text-white animate-pulse"
                    : "border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                }`}
              >
                {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <input
                type="text"
                dir="auto"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={isAr ? "اسأل المساعد الذكي أو المعلم التفاعلي..." : "Ask SpareParts-YE AI or Teacher..."}
                className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <button
                type="button"
                disabled={isSending || (!input.trim() && attachments.length === 0)}
                onClick={() => void handleSend()}
                aria-label={isAr ? "إرسال" : "Send"}
                className="p-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[9.5px] text-center text-slate-400">
              {isAr
                ? "تحقّق دائماً من رقم الشاصي والتوافق مع البائع أو فني معتمد قبل التركيب"
                : "Always verify exact VIN & part-number fitment with the seller or a certified mechanic"}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
