import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Cpu,
  Edit3,
  FileText,
  GraduationCap,
  Loader2,
  Mic,
  MicOff,
  Paperclip,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Wrench,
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
  welcomeAr: string;
  slangHint?: string;
}

interface FollowUpChip {
  labelEn: string;
  labelAr: string;
  promptEn: string;
  promptAr: string;
  accentSwitch?: ArabicAccentId;
  langSwitch?: "ar" | "en";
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
  activeRoleAr?: string;
  activeRoleEn?: string;
  workspaceLabel?: string;
  activeScreen?: string;
  activeScreenLabelAr?: string;
  activeScreenLabelEn?: string;
  targetRouteOrModal: string;
  safetyTier: string;
  gateStatus?: string;
  gateStatusLabelAr?: string;
  gateStatusLabelEn?: string;
  contextSignalsAr?: string[];
  contextSignalsEn?: string[];
  reasoningStepsAr?: string[];
  reasoningStepsEn?: string[];
  modelUsed?: string;
  identityScope: string;
  workspaceScope: string;
}

interface ContextEnvelope {
  platform?: string;
  platformId?: string;
  workspace_slug?: string;
  workspaceSlug?: string;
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
  speechText?: string;
  isWelcome?: boolean;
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
const AUTO_READ_STORAGE_KEY = "spareparts_ye_ai_concierge_auto_read";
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
  msa: {
    id: "msa",
    shortAr: "فصحى (معتدل)",
    shortEn: "MSA",
    isYemeni: false,
    locale: "ar-SA",
    rate: 1.0,
    pitch: 1.0,
    welcomeAr:
      "أهلاً وسهلاً بك! أنا رفيقك الذكي وخبير قطع الغيار في **SpareParts-YE**.\n\nأخبرني بنوع سيارتك أو القطعة التي تبحث عنها، أو أرسل **رقم الشاصي (VIN)** أو **صورة القطعة**، وسأساعدك خطوة بخطوة في التوافق ومقارنة الأصلي بالبديل وطلبات التسعيرة.",
  },
  "ye-sanaani": {
    id: "ye-sanaani",
    shortAr: "يمني · صنعاني",
    shortEn: "Yemeni · Sana'ani",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.95,
    pitch: 0.97,
    welcomeAr:
      "حياك الله يا غالي! أبشر، أنا معك خبير قطع الغيار والمعلم الذكي في **SpareParts-YE**.\n\nقل لي نوع السيارة والموديل والقطعة اللي تدور عليها، أو أرسل **رقم الشاصي (VIN)** أو **صورة القطعة** بالكاميرا، ومافيش مشكلة نضبط لك التوافق والاختيار الصح خطوة بخطوة.",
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
    welcomeAr:
      "أهلاً بك يا طيب ولا يهمك! أنا معك خبير قطع الغيار والمعلم الذكي في **SpareParts-YE**.\n\nشاركني نوع سيارتك واسم القطعة أو أرسل **رقم الشاصي (VIN)** أو **صورة القطعة**، وحاضر نرتب لك التوافق ومقارنة الأصلي بالتجاري عال العال.",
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
    welcomeAr:
      "حياك الله وعلى راسي! أبشر بالخير، أنا خبير قطع الغيار والمعلم الذكي في **SpareParts-YE**.\n\nأخبرني بنوع السيارة والقطعة المطلوبة أو أرسل **رقم الشاصي (VIN)** أو **صورة القطعة**، ونمشي معك في فحص التوافق والتسعيرة على أتم وجه.",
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
    welcomeAr:
      "أهلاً وسهلاً ومن عيوني! أنا خبير قطع الغيار والمعلم الذكي في **SpareParts-YE**.\n\nاكتب لي نوع السيارة والقطعة أو أرسل **رقم الشاصي (VIN)** أو **صورة القطعة**، ونتأكد من التوافق ونقارن الخيارات معاً خطوة بخطوة.",
    slangHint: "Use light, approachable Ta'izzi Yemeni phrasing while keeping parts details clear.",
  },
};

const WELCOME_EN =
  "Welcome! I'm your **SpareParts-YE** auto-parts specialist & interactive **Teacher AI**.\n\nTell me your vehicle make/model/year and the part you need—or share a **17-char VIN**, **OEM number**, or **part photo**—and I'll guide you step by step on fitment, OEM vs. aftermarket trade-offs, and multi-store RFQs.";

const THINKING_STEPS_AR = [
  "أفهم طلبك وأحلّل السياق...",
  "أتحقق من التوافق ورقم الشاصي و OEM...",
  "أراجع صلاحيات المساحة وبوابة الأمان...",
  "أجهّز الخطوات والإجابة الواضحة...",
];

const THINKING_STEPS_EN = [
  "Understanding your request...",
  "Checking fitment, VIN & OEM signals...",
  "Verifying workspace context & safety gate...",
  "Preparing clear next steps...",
];

const STARTER_CHIPS: FollowUpChip[] = [
  {
    labelEn: "Brake pads: OEM vs. aftermarket",
    labelAr: "أقمشة فرامل هايلوكس 2018 (أصلي أم بديل؟)",
    promptEn: "I need front brake pads for a 2018 Hilux diesel—should I pick OEM or Grade-A aftermarket?",
    promptAr: "أحتاج أقمشة فرامل أمامية لهايلوكس 2018 ديزل، هل الأفضل أصلي أم بديل ممتاز؟",
    subagent: "fitment_caveat",
  },
  {
    labelEn: "VIN & OEM fitment check",
    labelAr: "التحقق برقم الشاصي (VIN) و OEM",
    promptEn: "How do I verify 17-char VIN, OEM part numbers, and part photos before checkout?",
    promptAr: "كيف أتحقق من رقم الشاصي (VIN) ورقم القطعة (OEM) وصور القطعة قبل الشراء؟",
    subagent: "vin_oem_lookup",
  },
  {
    labelEn: "Teacher AI walkthrough",
    labelAr: "جولة المعلم الذكي خطوة بخطوة",
    promptEn: "Walk me step by step through VIN lookup, multi-store RFQs, or onboarding a spare parts store.",
    promptAr: "علّمني خطوة بخطوة كيف أستخدم SpareParts-YE للبحث بالشاصي وطلبات التسعيرة أو تسجيل متجر.",
    subagent: "teacher_ai",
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
    .replace(/\|/g, " ")
    .replace(/[*_`#>]+/g, " ")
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
  text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-slate-950 dark:text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={i}
          dir="ltr"
          className="inline-block px-1.5 py-0.5 mx-0.5 rounded-md bg-emerald-950/10 dark:bg-emerald-400/15 text-emerald-900 dark:text-emerald-200 border border-emerald-500/20 font-mono text-[0.86em] align-baseline"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <em key={i} className="italic opacity-90">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });

const isTableRow = (line: string) => {
  const t = line.trim();
  return t.startsWith("|") && t.endsWith("|") && t.split("|").length >= 4;
};

const isTableDivider = (line: string) => {
  const cells = line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
};

const parseTableCells = (line: string) =>
  line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((c) => c.trim());

const renderFormatted = (text: string): React.ReactNode => {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let paras: string[] = [];
  let bullets: string[] = [];
  let ordered: Array<{ num: string; text: string }> = [];
  let quotes: string[] = [];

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

  const flushO = (k: string) => {
    if (!ordered.length) return;
    const items = [...ordered];
    ordered = [];
    blocks.push(
      <ol key={k} className="space-y-1.5">
        {items.map((it, idx) => (
          <li key={idx} className="flex items-start gap-2 leading-relaxed">
            <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-600/15 dark:bg-emerald-400/20 text-[10px] font-bold text-emerald-800 dark:text-emerald-300">
              {it.num}
            </span>
            <span dir="auto" style={{ unicodeBidi: "plaintext" }} className="min-w-0 flex-1 break-words">
              {renderInline(it.text)}
            </span>
          </li>
        ))}
      </ol>
    );
  };

  const flushQ = (k: string) => {
    if (!quotes.length) return;
    const content = quotes.join("\n").trim();
    quotes = [];
    if (content) {
      blocks.push(
        <div
          key={k}
          dir="auto"
          style={{ unicodeBidi: "plaintext" }}
          className="rounded-lg border-s-2 border-amber-500/80 bg-amber-50/75 dark:bg-amber-950/35 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-950 dark:text-amber-100"
        >
          {renderInline(content)}
        </div>
      );
    }
  };

  const flushAll = (k: string) => {
    flushP(`p_${k}`);
    flushB(`b_${k}`);
    flushO(`o_${k}`);
    flushQ(`q_${k}`);
  };

  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx];
    const t = line.trim();

    if (!t) {
      flushAll(String(idx));
      idx += 1;
      continue;
    }

    // Markdown table block
    if (isTableRow(t) && idx + 1 < lines.length && isTableDivider(lines[idx + 1])) {
      flushAll(`tbl_${idx}`);
      const headers = parseTableCells(t);
      idx += 2;
      const rows: string[][] = [];
      while (idx < lines.length && isTableRow(lines[idx])) {
        rows.push(parseTableCells(lines[idx]));
        idx += 1;
      }
      blocks.push(
        <div key={`table_${idx}`} className="overflow-x-auto rounded-lg border border-slate-200/90 dark:border-slate-700/90 bg-white/95 dark:bg-slate-900/95 my-1">
          <table className="w-full text-[11px] border-collapse">
            <thead>
              <tr className="bg-emerald-50/90 dark:bg-emerald-950/60 border-b border-slate-200 dark:border-slate-700">
                {headers.map((h, hIdx) => (
                  <th
                    key={hIdx}
                    dir="auto"
                    style={{ unicodeBidi: "plaintext" }}
                    className="px-2 py-1.5 text-start font-bold text-emerald-950 dark:text-emerald-200 whitespace-nowrap"
                  >
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
              {rows.map((r, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  {headers.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      dir="auto"
                      style={{ unicodeBidi: "plaintext" }}
                      className="px-2 py-1.5 align-top text-slate-800 dark:text-slate-200 leading-snug"
                    >
                      {renderInline(r[cIdx] || "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Heading
    const hMatch = t.match(/^#{2,4}\s+(.+)$/);
    if (hMatch) {
      flushAll(`h_${idx}`);
      blocks.push(
        <div
          key={`hd_${idx}`}
          dir="auto"
          style={{ unicodeBidi: "plaintext" }}
          className="text-[11.5px] font-extrabold text-emerald-900 dark:text-emerald-300 pt-1"
        >
          {renderInline(hMatch[1])}
        </div>
      );
      idx += 1;
      continue;
    }

    // Blockquote / caveat callout
    const qMatch = t.match(/^>\s*(.+)$/);
    if (qMatch) {
      flushP(`pq_${idx}`);
      flushB(`bq_${idx}`);
      flushO(`oq_${idx}`);
      quotes.push(qMatch[1]);
      idx += 1;
      continue;
    }

    // Numbered list
    const oMatch = t.match(/^(\d+)[.)]\s+(.+)$/);
    if (oMatch) {
      flushP(`po_${idx}`);
      flushB(`bo_${idx}`);
      flushQ(`qo_${idx}`);
      ordered.push({ num: oMatch[1], text: oMatch[2] });
      idx += 1;
      continue;
    }

    // Unordered bullet
    const bMatch = t.match(/^[-*•]\s+(.+)$/);
    if (bMatch) {
      flushP(`pb_${idx}`);
      flushO(`ob_${idx}`);
      flushQ(`qb_${idx}`);
      bullets.push(bMatch[1]);
      idx += 1;
      continue;
    }

    flushB(`bp_${idx}`);
    flushO(`op_${idx}`);
    flushQ(`qp_${idx}`);
    paras.push(line);
    idx += 1;
  }

  flushAll("end");
  return <div className="space-y-1.5">{blocks}</div>;
};

export const SparePartsAiConciergeWidget: React.FC<{ uiLang: "ar" | "en" }> = ({ uiLang: initialLang }) => {
  const { activeShell, activeStoreSlug, navigateTo, currentUser } = useSpmp();
  const [open, setOpen] = useState(false);
  const [teacherMode, setTeacherMode] = useState(false);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [thinkingStepIdx, setThinkingStepIdx] = useState(0);
  const [contextEnvelope, setContextEnvelope] = useState<ContextEnvelope | null>(null);
  const [uiLang, setUiLang] = useState<"ar" | "en">(initialLang || "ar");
  const isAr = uiLang === "ar";
  const [selectedAccent, setSelectedAccent] = useState<ArabicAccentId>(() => readStoredAccent());
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const initialAccent = readStoredAccent();
    return [
      {
        id: "welcome_spmp",
        role: "assistant",
        isWelcome: true,
        text: (initialLang || "ar") === "ar" ? ACCENT_PROFILES[initialAccent].welcomeAr : WELCOME_EN,
        subagent: "teacher_ai",
        subagentLabelAr: "المعلم الذكي · خبير القطع",
        subagentLabelEn: "Teacher AI · Parts Specialist",
        followUpChips: STARTER_CHIPS,
      },
    ];
  });
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingTtsId, setLoadingTtsId] = useState<string | null>(null);
  const [voiceUnavailable, setVoiceUnavailable] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [autoSendVoice, setAutoSendVoice] = useState(false);
  const [autoReadReplies, setAutoReadReplies] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(AUTO_READ_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [pendingGate, setPendingGate] = useState<SparePartsConfirmationGate | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechRecognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const voiceTranscriptRef = useRef("");
  const backendTtsUnavailableRef = useRef(false);
  const autoReadRef = useRef(autoReadReplies);
  const sessionRef = useRef(0);

  useEffect(() => {
    setUiLang(initialLang || "ar");
  }, [initialLang]);

  // Keep the initial welcome bubble aligned with selected language & Yemeni dialect until user starts chatting
  useEffect(() => {
    setMessages((prev) => {
      if (prev.length !== 1 || !prev[0].isWelcome) return prev;
      const nextText = isAr ? ACCENT_PROFILES[selectedAccent].welcomeAr : WELCOME_EN;
      if (prev[0].text === nextText) return prev;
      return [{ ...prev[0], text: nextText }];
    });
  }, [isAr, selectedAccent]);

  // Rotate realistic thinking status labels while waiting for reply
  useEffect(() => {
    if (!isSending) {
      setThinkingStepIdx(0);
      return;
    }
    const timer = window.setInterval(() => {
      setThinkingStepIdx((prev) => (prev + 1) % THINKING_STEPS_AR.length);
    }, 1450);
    return () => window.clearInterval(timer);
  }, [isSending]);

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
        suggestedActions?: FollowUpChip[];
        actionChips?: ActionChip[];
      };
      if (data.contextEnvelope) {
        setContextEnvelope(data.contextEnvelope);
        const chips = data.followUpChips || data.suggestedActions;
        if (Array.isArray(chips) && chips.length > 0) {
          setMessages((prev) => {
            if (prev.length !== 1 || !prev[0].isWelcome) return prev;
            return [
              {
                ...prev[0],
                followUpChips: chips.slice(0, 3),
                actionChips: data.actionChips?.slice(0, 3) ?? prev[0].actionChips,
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
    autoReadRef.current = autoReadReplies;
    try {
      window.localStorage.setItem(AUTO_READ_STORAGE_KEY, autoReadReplies ? "1" : "0");
    } catch {
      // ignore
    }
  }, [autoReadReplies]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, isSending, open, pendingGate]);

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

  const speakBrowser = async (
    msgId: string,
    text: string,
    override?: { locale?: string; rate?: number; pitch?: number }
  ): Promise<boolean> => {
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
        u.lang = voice?.lang || override?.locale || profile.locale;
        u.rate = override?.rate ?? profile.rate;
        u.pitch = override?.pitch ?? profile.pitch;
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

  const handleSpeak = async (
    msg: ChatMessage,
    accentOverride?: ArabicAccentId,
    speechTextOverride?: string
  ) => {
    if (speakingId === msg.id) {
      stopSpeech();
      return;
    }
    stopSpeech();
    setNotice(null);

    const activeAccent = accentOverride ?? selectedAccent;
    const spokenSource = sanitizeForSpeech(speechTextOverride || msg.speechText || msg.text).slice(0, 950);
    if (!spokenSource) return;

    const fallbackToBrowser = async (override?: { locale?: string; rate?: number; pitch?: number }) => {
      activeAudioRef.current = null;
      const ok = await speakBrowser(msg.id, spokenSource, override);
      if (!ok) {
        setSpeakingId(null);
        setVoiceUnavailable(true);
      }
    };

    const playUrl = (url: string, override?: { locale?: string; rate?: number; pitch?: number }) => {
      const a = new Audio(url);
      activeAudioRef.current = a;
      setSpeakingId(msg.id);
      let fellBack = false;
      const triggerFallback = () => {
        if (fellBack) return;
        fellBack = true;
        if (activeAudioRef.current === a) {
          void fallbackToBrowser(override);
        }
      };
      a.onended = () => {
        if (activeAudioRef.current === a) activeAudioRef.current = null;
        setSpeakingId((curr) => (curr === msg.id ? null : curr));
      };
      a.onerror = triggerFallback;
      void a.play().catch(triggerFallback);
    };

    const profile = ACCENT_PROFILES[activeAccent];
    const defaultBrowserOverride = {
      locale: isAr ? "ar-YE" : "en-US",
      rate: isAr ? profile.rate : 1.0,
      pitch: isAr ? profile.pitch : 1.0,
    };

    if (msg.voiceAudioDataUrl && msg.voiceAudioAccent === activeAccent) {
      playUrl(msg.voiceAudioDataUrl, defaultBrowserOverride);
      return;
    }

    let browserOverride: { locale?: string; rate?: number; pitch?: number } = defaultBrowserOverride;

    if (!backendTtsUnavailableRef.current) {
      setLoadingTtsId(msg.id);
      try {
        const res = await fetch("/api/ai/concierge-tts", {
          method: "POST",
          headers: buildAuthHeaders(true),
          body: JSON.stringify({
            text: spokenSource,
            voice: "Kore",
            accent: activeAccent,
            voiceAccent: activeAccent,
            locale: isAr ? "ar-YE" : "en-US",
            language: uiLang,
            uiLang,
          }),
        });
        if (res.status === 404 || res.status === 501 || res.status === 503) {
          backendTtsUnavailableRef.current = true;
        }
        const data = (await res.json().catch(() => ({}))) as {
          audioDataUrl?: string | null;
          fallback?: boolean;
          locale?: string;
          rate?: number;
          pitch?: number;
          speechText?: string;
        };
        if (res.ok && data.locale) {
          browserOverride = {
            locale: data.locale,
            rate: data.rate ?? defaultBrowserOverride.rate,
            pitch: data.pitch ?? defaultBrowserOverride.pitch,
          };
        }
        if (res.ok && data.audioDataUrl) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.id
                ? { ...m, voiceAudioDataUrl: data.audioDataUrl || undefined, voiceAudioAccent: activeAccent }
                : m
            )
          );
          playUrl(data.audioDataUrl, browserOverride);
          return;
        }
      } catch {
        // fallback to browser speechSynthesis
      } finally {
        setLoadingTtsId(null);
      }
    }

    await fallbackToBrowser(browserOverride);
  };

  const handleCopyMessage = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.text);
      setCopiedId(msg.id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === msg.id ? null : curr));
      }, 1800);
    } catch {
      setNotice(isAr ? "تعذر النسخ التلقائي — يمكنك تحديد النص يدوياً." : "Could not copy automatically — please select text manually.");
    }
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
      stopSpeech();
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
    options?: { bypassClientGate?: boolean; langOverride?: "ar" | "en" }
  ) => {
    const query = (overrideText ?? input).trim();
    const pendingAtts = [...attachments];
    if (!query && pendingAtts.length === 0) return;
    if (isSending) return;

    const effectiveLang = options?.langOverride ?? uiLang;
    if (options?.langOverride && options.langOverride !== uiLang) {
      setUiLang(options.langOverride);
    }

    if (!options?.bypassClientGate && query) {
      const wsLabel = contextEnvelope?.workspaceLabel || activeStoreSlug || "SpareParts-YE";
      const roleLabel = contextEnvelope
        ? effectiveLang === "ar"
          ? contextEnvelope.displayRoleAr
          : contextEnvelope.displayRoleEn
        : effectiveLang === "ar"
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
      text: query || (effectiveLang === "ar" ? "تحليل صورة القطعة المرفقة." : "Analyze attached part image."),
      attachments: pendingAtts.map((a) => ({ name: a.name, mimeType: a.mimeType, dataUrl: a.dataUrl })),
    };

    const historyPayload = messages
      .filter((m) => !m.isWelcome)
      .slice(-12)
      .map((m) => ({ role: m.role, text: m.text }));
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
          language: effectiveLang,
          uiLang: effectiveLang,
          accent: effectiveAccent,
          voiceAccent: effectiveAccent,
          locale: effectiveLang === "ar" ? "ar-YE" : "en-US",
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
        speechFriendlyReply?: string;
        subagent?: string;
        subagentLabelAr?: string;
        subagentLabelEn?: string;
        followUpChips?: FollowUpChip[];
        suggestedActions?: FollowUpChip[];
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
      const nextChips =
        Array.isArray(data.followUpChips) && data.followUpChips.length > 0
          ? data.followUpChips
          : Array.isArray(data.suggestedActions) && data.suggestedActions.length > 0
          ? data.suggestedActions
          : STARTER_CHIPS;
      const assistantMsg: ChatMessage = {
        id: nextClientId("a"),
        role: "assistant",
        text:
          data.reply ||
          (isAr ? "عذراً، لم أتمكن من صياغة الرد الآن." : "Sorry, I couldn't generate a reply right now."),
        speechText: data.speechFriendlyReply,
        subagent: data.subagent,
        subagentLabelAr: data.subagentLabelAr,
        subagentLabelEn: data.subagentLabelEn,
        followUpChips: nextChips.slice(0, 3),
        actionChips: Array.isArray(data.actionChips) ? data.actionChips.slice(0, 3) : undefined,
        executionTrace: data.executionTrace,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      if (autoReadRef.current && assistantMsg.text) {
        void handleSpeak(assistantMsg, effectiveAccent, assistantMsg.speechText || assistantMsg.text);
      }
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

  const thinkingLabel = isAr
    ? THINKING_STEPS_AR[thinkingStepIdx % THINKING_STEPS_AR.length]
    : THINKING_STEPS_EN[thinkingStepIdx % THINKING_STEPS_EN.length];

  const getGateBadgeClass = (gateStatus?: string, safetyTier?: string) => {
    if (gateStatus === "rbac_blocked" || safetyTier === "restricted_denied") {
      return "bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-200 border-rose-200 dark:border-rose-800";
    }
    if (gateStatus === "pending_confirmation" || safetyTier === "confirmation_required") {
      return "bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700";
    }
    return "bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800";
  };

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
          className="group inline-flex items-center gap-2.5 px-4 py-2.5 rounded-full bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] text-white text-xs font-bold shadow-xl border border-emerald-400/40 transition-all"
        >
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-200" />
          </span>
          <Sparkles className="w-4 h-4 transition-transform group-hover:rotate-12" />
          <span>{isAr ? "المساعد الذكي · المعلم" : "AI Assistant · Teacher"}</span>
        </button>
      ) : (
        <div
          data-testid="spareparts-unified-ai-drawer"
          className="w-[min(94vw,444px)] h-[min(82vh,640px)] rounded-2xl bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
        >
          {/* Clean 2-row RTL-safe header */}
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-gradient-to-b from-emerald-50/75 to-slate-50/95 dark:from-emerald-950/45 dark:to-slate-900 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white flex items-center justify-center shadow-sm shrink-0">
                  <Wrench className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[12.5px] font-extrabold leading-tight text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                    <span>{isAr ? "المساعد الذكي" : "Unified AI"}</span>
                    <span className="text-slate-400 dark:text-slate-500">·</span>
                    <span dir="ltr" className="text-emerald-700 dark:text-emerald-400">SpareParts-YE</span>
                  </h2>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-tight mt-0.5 truncate">
                    {isAr ? "خبير قطع الغيار والورش · المعلم الذكي" : "Auto-Parts Specialist · Teacher AI"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  data-testid="spareparts-ai-header-listen-btn"
                  onClick={() => {
                    if (speakingId) {
                      stopSpeech();
                      return;
                    }
                    const latestAssistant = [...messages].reverse().find((m) => m.role === "assistant");
                    if (latestAssistant) void handleSpeak(latestAssistant);
                  }}
                  disabled={Boolean(loadingTtsId) || voiceUnavailable}
                  title={speakingId ? (isAr ? "إيقاف الصوت" : "Stop speaking") : isAr ? "استماع لآخر رد" : "Listen to latest reply"}
                  className={`inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold rounded-lg border transition-colors disabled:opacity-50 ${
                    speakingId
                      ? "bg-rose-50 dark:bg-rose-950/60 border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-200"
                      : "border-emerald-200 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                  }`}
                >
                  {loadingTtsId ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : speakingId ? (
                    <>
                      <span className="inline-flex items-end gap-0.5 h-2.5" aria-hidden="true">
                        <span className="w-0.5 h-2 bg-rose-600 rounded-full animate-pulse" />
                        <span className="w-0.5 h-2.5 bg-rose-600 rounded-full animate-bounce" />
                        <span className="w-0.5 h-1.5 bg-rose-600 rounded-full animate-pulse" />
                      </span>
                      <span>{isAr ? "إيقاف" : "Stop"}</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3 h-3" />
                      <span>{isAr ? "استماع" : "Listen"}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setUiLang((l) => (l === "ar" ? "en" : "ar"))}
                  className="px-2 py-1 text-[10px] font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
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
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span
                  data-testid="spareparts-ai-context-badge"
                  dir="auto"
                  style={{ unicodeBidi: "plaintext" }}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800 text-[10px] font-semibold text-emerald-800 dark:text-emerald-200 min-w-0 flex-1"
                  title={liveBadgeText}
                >
                  <ShieldCheck className="w-3 h-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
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
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border shrink-0 transition-all active:scale-95 ${
                    teacherMode
                      ? "bg-amber-500 text-slate-950 border-amber-500 shadow-sm"
                      : "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700 hover:bg-amber-100"
                  }`}
                >
                  <GraduationCap className="w-3 h-3" />
                  <span>{isAr ? "المعلم الذكي" : "Teacher AI"}</span>
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                  {isAr ? "اللهجة:" : "Dialect:"}
                </span>
                <select
                  data-testid="spareparts-ai-accent-select"
                  value={selectedAccent}
                  onChange={(e) => setSelectedAccent(e.target.value as ArabicAccentId)}
                  aria-label={isAr ? "اللهجة الصوتية والمحادثة" : "Voice & chat dialect"}
                  className="flex-1 min-w-0 px-2.5 py-1 text-[10.5px] font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                >
                  {ACCENT_ORDER.map((id) => (
                    <option key={id} value={id}>
                      {isAr ? ACCENT_PROFILES[id].shortAr : ACCENT_PROFILES[id].shortEn}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Messages stream */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs scroll-smooth">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              const isLatest = msg.id === messages[messages.length - 1]?.id;
              const trace = msg.executionTrace;
              const isTraceOpen = Boolean(expandedTraces[msg.id]);
              return (
                <div key={msg.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}>
                  <div
                    className={`max-w-[94%] rounded-2xl px-3.5 py-2.5 shadow-sm ${
                      isUser
                        ? "bg-emerald-700 text-white rounded-ee-sm"
                        : msg.isWelcome
                        ? "bg-gradient-to-br from-emerald-50/85 via-white to-slate-50 dark:from-emerald-950/45 dark:via-slate-900 dark:to-slate-900 text-slate-900 dark:text-slate-100 border border-emerald-200/80 dark:border-emerald-800/70 rounded-es-sm"
                        : "bg-slate-50 dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 border border-slate-200/85 dark:border-slate-700/80 rounded-es-sm"
                    }`}
                  >
                    {!isUser && (
                      <div className="flex items-center justify-between gap-2 pb-1.5 mb-2 border-b border-slate-200/70 dark:border-slate-700/70 text-[10px] text-slate-500 dark:text-slate-400">
                        <span className="font-bold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1 min-w-0">
                          {msg.subagent === "teacher_ai" ? (
                            <GraduationCap className="w-3 h-3 text-amber-600 shrink-0" />
                          ) : (
                            <Sparkles className="w-3 h-3 text-emerald-600 shrink-0" />
                          )}
                          <span className="truncate">
                            {isAr ? msg.subagentLabelAr || "المساعد الذكي" : msg.subagentLabelEn || "SpareParts-YE AI"}
                          </span>
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleCopyMessage(msg)}
                            title={isAr ? "نسخ الرد" : "Copy reply"}
                            className="inline-flex items-center gap-0.5 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                <span className="text-emerald-700 dark:text-emerald-400">{isAr ? "نُسخ" : "Copied"}</span>
                              </>
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSpeak(msg)}
                            disabled={loadingTtsId === msg.id || voiceUnavailable}
                            className={`inline-flex items-center gap-1 disabled:opacity-50 transition-colors ${
                              speakingId === msg.id
                                ? "text-rose-600 dark:text-rose-400 font-bold"
                                : "hover:text-emerald-700 dark:hover:text-emerald-300"
                            }`}
                          >
                            {loadingTtsId === msg.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : voiceUnavailable ? (
                              <VolumeX className="w-3 h-3" />
                            ) : speakingId === msg.id ? (
                              <>
                                <Square className="w-2.5 h-2.5 fill-current text-rose-600" />
                                <span className="inline-flex items-end gap-0.5 h-2.5" aria-hidden="true">
                                  <span className="w-0.5 h-1.5 bg-rose-500 rounded-full animate-pulse" />
                                  <span className="w-0.5 h-2.5 bg-rose-600 rounded-full animate-bounce" />
                                  <span className="w-0.5 h-2 bg-rose-500 rounded-full animate-pulse" />
                                </span>
                              </>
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

                    {/* Collapsible Reasoning & Execution Trace drawer */}
                    {!isUser && trace && (
                      <div
                        data-testid="spareparts-reasoning-trace"
                        className="mt-2.5 pt-2 border-t border-slate-200/75 dark:border-slate-700/75"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTraces((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                            }
                            className="inline-flex items-center gap-1 text-[10.5px] font-bold text-emerald-700 dark:text-emerald-400 hover:text-emerald-900 dark:hover:text-emerald-300 transition-colors"
                          >
                            {isTraceOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            <Cpu className="w-3 h-3" />
                            <span>{isAr ? "خطوات التفكير والتنفيذ" : "Reasoning & Trace"}</span>
                          </button>
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold border ${getGateBadgeClass(
                              trace.gateStatus,
                              trace.safetyTier
                            )}`}
                          >
                            {isAr
                              ? trace.gateStatusLabelAr || trace.safetyTier
                              : trace.gateStatusLabelEn || trace.safetyTier}
                          </span>
                        </div>

                        {isTraceOpen && (
                          <div className="mt-2 p-2.5 rounded-xl bg-white/95 dark:bg-slate-950/90 border border-slate-200 dark:border-slate-700/80 text-[10.5px] space-y-2 text-slate-700 dark:text-slate-300">
                            <div className="grid grid-cols-2 gap-1.5">
                              <div className="rounded-lg bg-slate-50 dark:bg-slate-900 px-2 py-1 border border-slate-200/70 dark:border-slate-800">
                                <div className="text-[9px] text-slate-400 font-semibold">
                                  {isAr ? "النية المكتشفة" : "Matched Intent"}
                                </div>
                                <div dir="ltr" className="font-mono text-[10px] font-bold text-slate-900 dark:text-slate-100 truncate">
                                  {trace.intent}
                                </div>
                              </div>
                              <div className="rounded-lg bg-slate-50 dark:bg-slate-900 px-2 py-1 border border-slate-200/70 dark:border-slate-800">
                                <div className="text-[9px] text-slate-400 font-semibold">
                                  {isAr ? "الدور ومساحة العمل" : "Role & Workspace"}
                                </div>
                                <div className="font-semibold text-[10px] text-slate-900 dark:text-slate-100 truncate">
                                  {isAr
                                    ? `${trace.activeRoleAr || trace.identityScope} · ${trace.workspaceLabel || trace.workspaceScope}`
                                    : `${trace.activeRoleEn || trace.identityScope} · ${trace.workspaceLabel || trace.workspaceScope}`}
                                </div>
                              </div>
                            </div>

                            {((isAr ? trace.contextSignalsAr : trace.contextSignalsEn) || []).length > 0 && (
                              <div>
                                <div className="text-[9.5px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                                  {isAr ? "إشارات السياق المستخدمة:" : "Context signals used:"}
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  {((isAr ? trace.contextSignalsAr : trace.contextSignalsEn) || []).map((sig, sIdx) => (
                                    <span
                                      key={sIdx}
                                      dir="auto"
                                      style={{ unicodeBidi: "plaintext" }}
                                      className="px-1.5 py-0.5 rounded-md bg-emerald-50/80 dark:bg-emerald-950/50 border border-emerald-200/70 dark:border-emerald-800/70 text-[9.5px] text-emerald-900 dark:text-emerald-200"
                                    >
                                      {sig}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {((isAr ? trace.reasoningStepsAr : trace.reasoningStepsEn) || []).length > 0 && (
                              <div>
                                <div className="text-[9.5px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                                  {isAr ? "ملخص خطوات التفكير:" : "Reasoning summary:"}
                                </div>
                                <ol className="space-y-1">
                                  {((isAr ? trace.reasoningStepsAr : trace.reasoningStepsEn) || []).map((st, stIdx) => (
                                    <li key={stIdx} className="flex items-start gap-1.5 leading-snug">
                                      <span className="font-mono text-[9.5px] font-bold text-emerald-700 dark:text-emerald-400 shrink-0">
                                        {stIdx + 1}.
                                      </span>
                                      <span dir="auto" style={{ unicodeBidi: "plaintext" }}>
                                        {st}
                                      </span>
                                    </li>
                                  ))}
                                </ol>
                              </div>
                            )}

                            <div className="flex items-center justify-between pt-1 border-t border-slate-200/70 dark:border-slate-800 text-[9.5px] text-slate-400">
                              <span>
                                {isAr ? "الوحدة:" : "Agent:"}{" "}
                                <strong className="text-slate-600 dark:text-slate-300">
                                  {isAr ? trace.subagentLabelAr : trace.subagentLabelEn}
                                </strong>
                              </span>
                              {trace.modelUsed && (
                                <span dir="ltr" className="font-mono text-[9px]">
                                  {trace.modelUsed}
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {!isUser && !isSending && isLatest && msg.actionChips && msg.actionChips.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5 max-w-[96%]">
                      {msg.actionChips.slice(0, 3).map((ac) => (
                        <button
                          key={ac.id}
                          type="button"
                          onClick={() => handleActionChip(ac)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[10.5px] font-bold bg-slate-900 dark:bg-emerald-600 text-white hover:bg-emerald-800 dark:hover:bg-emerald-500 hover:-translate-y-0.5 active:scale-[0.98] shadow-sm transition-all"
                        >
                          <Compass className="w-3 h-3" />
                          <span>{isAr ? ac.labelAr : ac.labelEn}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {!isUser && !isSending && isLatest && msg.followUpChips && msg.followUpChips.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[96%]">
                      {msg.followUpChips.slice(0, 3).map((ch, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            void handleSend(
                              ch.langSwitch === "en" ? ch.promptEn : isAr ? ch.promptAr : ch.promptEn,
                              ch.accentSwitch,
                              ch.subagent,
                              ch.langSwitch ? { langOverride: ch.langSwitch } : undefined
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[10.5px] font-medium bg-emerald-50/90 dark:bg-emerald-950/55 text-emerald-900 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 hover:border-emerald-300 hover:-translate-y-0.5 active:scale-[0.98] transition-all text-start"
                        >
                          <Sparkles className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span dir="auto" style={{ unicodeBidi: "plaintext" }}>
                            {isAr ? ch.labelAr : ch.labelEn}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Animated thinking / typing indicator with rotating domain status labels */}
            {isSending && (
              <div
                data-testid="spareparts-thinking-indicator"
                className="inline-flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl rounded-es-sm bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/70 text-[11px] text-emerald-900 dark:text-emerald-200 shadow-sm"
              >
                <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 animate-pulse shrink-0" />
                <span className="inline-flex gap-1 shrink-0" aria-hidden="true">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400 animate-bounce" style={{ animationDelay: "0ms" }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400 animate-bounce" style={{ animationDelay: "150ms" }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400 animate-bounce" style={{ animationDelay: "300ms" }} />
                </span>
                <span className="font-medium transition-opacity duration-300">{thinkingLabel}</span>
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
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1 text-[10px]">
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
              <span dir="auto" style={{ unicodeBidi: "plaintext" }}>{notice}</span>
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
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium transition-colors"
                >
                  <Camera className="w-3 h-3 text-emerald-600" />
                  <span>{isAr ? "تصوير قطعة" : "Part Photo"}</span>
                </button>
                <button
                  type="button"
                  data-testid="spareparts-ai-autoread-toggle"
                  onClick={() => {
                    setAutoReadReplies((v) => {
                      const next = !v;
                      if (!next) stopSpeech();
                      return next;
                    });
                  }}
                  title={
                    isAr
                      ? "تشغيل/إيقاف القراءة الصوتية التلقائية للردود (محادثة صوتية تفاعلية)"
                      : "Toggle automatic voice playback for assistant replies"
                  }
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border font-medium transition-colors ${
                    autoReadReplies
                      ? "bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200"
                      : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400"
                  }`}
                >
                  <Volume2 className="w-3 h-3" />
                  <span>{isAr ? (autoReadReplies ? "نطق تلقائي" : "نطق يدوي") : autoReadReplies ? "Auto-Read" : "Manual Audio"}</span>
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
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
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
                placeholder={isAr ? "اكتب سؤالك، نوع السيارة، أو رقم الشاصي..." : "Ask a question, vehicle model, or VIN..."}
                className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <button
                type="button"
                disabled={isSending || (!input.trim() && attachments.length === 0)}
                onClick={() => void handleSend()}
                aria-label={isAr ? "إرسال" : "Send"}
                className="p-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 active:scale-95 disabled:opacity-50 text-white transition-all"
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
