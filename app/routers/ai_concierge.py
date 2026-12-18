import asyncio
import base64
import io
import json
import logging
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

logger = logging.getLogger("spareparts_ye.ai_concierge")
router = APIRouter()

PLATFORM_ID = "spareparts-ye"
PRIMARY_CHAT_MODEL = "gemini-2.5-flash"
FALLBACK_CHAT_MODEL = "gemini-2.5-pro"
TTS_MODEL = "gemini-2.5-flash-preview-tts"

_EDGE_VOICE_PROFILES: dict[str, dict[str, str]] = {
    "msa": {"voice": "ar-SA-ZariyahNeural", "rate": "+0%", "pitch": "+0Hz"},
    "ye-sanaani": {"voice": "ar-YE-SalehNeural", "rate": "-4%", "pitch": "-2Hz"},
    "ye-adeni": {"voice": "ar-YE-MaryamNeural", "rate": "+2%", "pitch": "+2Hz"},
    "ye-hadhrami": {"voice": "ar-YE-SalehNeural", "rate": "-3%", "pitch": "-1Hz"},
    "ye-taizzi": {"voice": "ar-YE-MaryamNeural", "rate": "+0%", "pitch": "+1Hz"},
    "en": {"voice": "en-US-JennyNeural", "rate": "+0%", "pitch": "+0Hz"},
}

_ACCENT_ALIASES: dict[str, str] = {
    "msa": "msa",
    "fusha": "msa",
    "standard": "msa",
    "arabic-msa": "msa",
    "ar-sa": "msa",
    "فصحى": "msa",
    "ye-sanaani": "ye-sanaani",
    "ye_sanaani": "ye-sanaani",
    "sanaani": "ye-sanaani",
    "sanaa": "ye-sanaani",
    "صنعاني": "ye-sanaani",
    "ye-adeni": "ye-adeni",
    "ye_adeni": "ye-adeni",
    "adeni": "ye-adeni",
    "aden": "ye-adeni",
    "عدني": "ye-adeni",
    "ye-hadhrami": "ye-hadhrami",
    "ye_hadhrami": "ye-hadhrami",
    "hadhrami": "ye-hadhrami",
    "hadrami": "ye-hadhrami",
    "حضرمي": "ye-hadhrami",
    "ye-taizzi": "ye-taizzi",
    "ye_taizzi": "ye-taizzi",
    "taizzi": "ye-taizzi",
    "taizi": "ye-taizzi",
    "taiz": "ye-taizzi",
    "تعزي": "ye-taizzi",
}


def _normalize_accent(raw: Any, default: str = "ye-sanaani") -> str:
    key = str(raw or "").strip().lower().replace("_", "-")
    if key in _ACCENT_ALIASES:
        return _ACCENT_ALIASES[key]
    for alias, canonical in _ACCENT_ALIASES.items():
        if alias and alias in key:
            return canonical
    return default


def _normalize_ui_lang(raw: Any, default: str = "ar") -> str:
    s = str(raw or "").strip().lower()
    if s == "en" or s.startswith("en-") or s == "english":
        return "en"
    if s == "ar" or s.startswith("ar-") or s == "arabic":
        return "ar"
    return default

_ACCENT_STYLES: dict[str, dict[str, Any]] = {
    "msa": {
        "label_ar": "فصحى معاصرة",
        "label_en": "Modern Standard Arabic",
        "locale": "ar-SA",
        "rate": 1.0,
        "pitch": 1.0,
        "chat_hint": "Use warm, clear, modern Arabic (فصحى معاصرة ودودة وعملية) when replying in Arabic, keeping technical auto-parts specs crisp.",
        "tts_style": "Speak the following text in a warm, natural, clear Modern Standard Arabic concierge voice:",
        "greeting_ar": "أهلاً وسهلاً بك! أنا رفيقك الذكي وخبير قطع الغيار في **SpareParts-YE**.",
        "greeting_body_ar": "يسعدني مساعدتك اليوم بكل وضوح — سواء كنت تبحث عن قطعة غيار محددة برقم الشاصي (`VIN`) أو رقم `OEM`، أو تقارن بين الأصلي والبديل، أو تجهّز طلب تسعيرة (`RFQ`) من عدة متاجر. أخبرني بنوع سيارتك أو القطعة التي تحتاجها ولنبدأ مباشرة!",
        "opener_ar": "أهلاً بك، يسعدني مساعدتك خطوة بخطوة:",
        "closer_ar": "إذا زودتني برقم الشاصي أو صورة القطعة أؤكد لك التطابق بدقة أعلى.",
    },
    "ye-sanaani": {
        "label_ar": "يمني · صنعاني",
        "label_en": "Yemeni · Sana'ani",
        "locale": "ar-YE",
        "rate": 0.95,
        "pitch": 0.97,
        "chat_hint": "Naturally weave in light, warm, business-appropriate Sana'ani Yemeni phrasing (حياك الله، أبشر، تمام، مافيش مشكلة، يا غالي) while keeping OEM numbers, VIN, and technical fitment specs crystal clear.",
        "tts_style": "Speak the following text naturally in a warm, friendly Yemeni Sana'ani Arabic tone (اللهجة الصنعانية الودودة):",
        "greeting_ar": "حياك الله يا غالي! أبشر، أنا معك خبير قطع الغيار والمعلم الذكي في **SpareParts-YE**.",
        "greeting_body_ar": "قل لي إيش سيارتك وإيش القطعة اللي تدور عليها، أو أرسل لي رقم الشاصي (`VIN`) أو صوّر القطعة بالكاميرا ومافيش أي مشكلة — نطابق لك القطعة الصح ونقارن الأصلي بالبديل ونرتب لك تسعيرة من عدة متاجر خطوة بخطوة!",
        "opener_ar": "حياك الله يا غالي، أبشر — خلّينا نمشي فيها بوضوح:",
        "closer_ar": "أرسل لي رقم الشاصي أو صورة القطعة ومافيش أي مشكلة، نضبط لك التطابق بالضبط.",
    },
    "ye-adeni": {
        "label_ar": "يمني · عدني",
        "label_en": "Yemeni · Adeni",
        "locale": "ar-YE",
        "rate": 1.02,
        "pitch": 1.04,
        "chat_hint": "Naturally weave in light, friendly, business-appropriate Adeni Yemeni phrasing (أهلاً بك، ولا يهمك، عال العال، حاضر، يا طيب) while keeping OEM numbers, VIN, and technical fitment specs crystal clear.",
        "tts_style": "Speak the following text naturally in a warm, breezy, friendly Yemeni Adeni Arabic tone (اللهجة العدنية اللطيفة):",
        "greeting_ar": "أهلاً بك يا طيب ولا يهمك! أنا معك خبير قطع الغيار والمعلم الذكي في **SpareParts-YE**، أمورك عال العال.",
        "greeting_body_ar": "شاركني نوع سيارتك والموديل والقطعة اللي تحتاجها، أو ابعث لي رقم الشاصي (`VIN`) أو صورة القطعة، وحاضر نطابقها لك بدقة ونشوف لك أفضل خيار أصلي أو بديل وتسعيرة (`RFQ`) مرتبة!",
        "opener_ar": "أهلاً بك ولا يهمك — نرتبها لك عال العال:",
        "closer_ar": "لو عندك رقم الشاصي أو صورة للقطعة أرسلها وحاضر نطابقها لك بدقة.",
    },
    "ye-hadhrami": {
        "label_ar": "يمني · حضرمي",
        "label_en": "Yemeni · Hadhrami",
        "locale": "ar-YE",
        "rate": 0.96,
        "pitch": 0.98,
        "chat_hint": "Naturally weave in light, warm, courteous Hadhrami Yemeni phrasing (حياك الله، على راسي، أبشر بالخير، طيب، ما تقصّر) while keeping OEM numbers, VIN, and technical fitment specs crystal clear.",
        "tts_style": "Speak the following text naturally in a warm, courteous, calm Yemeni Hadhrami Arabic tone (اللهجة الحضرمية الهادئة):",
        "greeting_ar": "حياك الله وعلى راسي! أبشر بالخير، أنا خبير قطع الغيار والمعلم الذكي في **SpareParts-YE**.",
        "greeting_body_ar": "أمرني يا طيب — اذكر لي نوع السيارة والموديل والقطعة المطلوبة، أو زودني برقم الشاصي (`VIN`) أو صورة القطعة، ونضبط لك فحص التوافق ومقارنة الأصلي بالتجاري وطلبات التسعيرة على أتم وجه.",
        "opener_ar": "حياك الله وعلى راسي، أبشر بالخير — هذا التفصيل الواضح:",
        "closer_ar": "لو تشاركنا رقم الشاصي أو صورة القطعة نضبط لك التطابق على أتم وجه.",
    },
    "ye-taizzi": {
        "label_ar": "يمني · تعزي",
        "label_en": "Yemeni · Ta'izzi",
        "locale": "ar-YE",
        "rate": 0.99,
        "pitch": 1.02,
        "chat_hint": "Naturally weave in light, approachable, business-appropriate Ta'izzi Yemeni phrasing (أهلاً وسهلاً، من عيوني، تمام، خطوة بخطوة، يا غالي) while keeping OEM numbers, VIN, and technical fitment specs crystal clear.",
        "tts_style": "Speak the following text naturally in a warm, clear, approachable Yemeni Ta'izzi Arabic tone (اللهجة التعزية الواضحة):",
        "greeting_ar": "أهلاً وسهلاً ومن عيوني! أنا خبير قطع الغيار والمعلم الذكي في **SpareParts-YE**، نساعدك خطوة بخطوة.",
        "greeting_body_ar": "أخبرني بنوع سيارتك والقطعة اللي تدور لها، أو شاركني رقم الشاصي (`VIN`) أو صورة القطعة، ونتأكد سوا من التطابق ونقارن لك الأصلي والبديل ونجهز طلب التسعيرة بكل سهولة!",
        "opener_ar": "أهلاً وسهلاً ومن عيوني — نمشي معك فيها خطوة بخطوة:",
        "closer_ar": "شاركني رقم الشاصي أو صورة القطعة ونتأكد من التوافق سوا بكل دقة.",
    },
}

_SUBAGENTS: dict[str, dict[str, str]] = {
    "teacher_ai": {"id": "teacher_ai", "labelAr": "المعلم الذكي", "labelEn": "Teacher AI"},
    "vin_oem_lookup": {"id": "vin_oem_lookup", "labelAr": "البحث بالشاصي و OEM", "labelEn": "VIN / OEM Lookup"},
    "multi_store_rfq": {"id": "multi_store_rfq", "labelAr": "طلبات التسعيرة RFQ", "labelEn": "Multi-Store RFQ"},
    "inventory_warehouse": {"id": "inventory_warehouse", "labelAr": "المخزون والفروع", "labelEn": "Inventory & Warehouses"},
    "fitment_caveat": {"id": "fitment_caveat", "labelAr": "التوافق والسلامة", "labelEn": "Fitment & Safety"},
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

_GREETING_RE = re.compile(
    r"^\s*(?:السلام\s+عليكم(?:\s+ورحمة\s+الله(?:\s+وبركاته)?)?|مرحبا|مرحباً|أهلا|أهلاً|اهلا|هلا|حياك|يا\s+غالي|صباح\s+الخير|مساء\s+الخير|هاي|الو|hi|hello|hey|good\s+(?:morning|afternoon|evening)|salaam|salam)[!؟?.\s]*$",
    re.I,
)

_VIN_RE = re.compile(r"\b[A-HJ-NPR-Z0-9]{17}\b", re.I)
_OEM_RE = re.compile(r"\b(?:[A-Z0-9]{4,6}-[A-Z0-9]{4,6}(?:-[A-Z0-9]{2,4})?|\d[A-Z]-\d{4}|\d{5,10}[A-Z]{0,2})\b", re.I)
_YEAR_RE = re.compile(r"\b(199\d|20[0-2]\d)\b")

_VEHICLE_PATTERNS: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"(?:هايلوكس|هايلكس|هيلوكس|hilux)", re.I), "تويوتا هايلوكس", "Toyota Hilux"),
    (re.compile(r"(?:لاند\s*كروزر|لاندكروزر|شاص|ربع|صالون\s*تويوتا|land\s*cruiser)", re.I), "تويوتا لاندكروزر", "Toyota Land Cruiser"),
    (re.compile(r"(?:برادو|prado)", re.I), "تويوتا برادو", "Toyota Prado"),
    (re.compile(r"(?:كامري|camry)", re.I), "تويوتا كامري", "Toyota Camry"),
    (re.compile(r"(?:كورولا|corolla)", re.I), "تويوتا كورولا", "Toyota Corolla"),
    (re.compile(r"(?:يارس|yaris)", re.I), "تويوتا يارس", "Toyota Yaris"),
    (re.compile(r"(?:راف\s*4|راف\s*فور|rav4)", re.I), "تويوتا راف 4", "Toyota RAV4"),
    (re.compile(r"(?:هايس|باص\s*تويوتا|hiace)", re.I), "تويوتا هايس", "Toyota Hiace"),
    (re.compile(r"(?:تويوتا|toyota)", re.I), "تويوتا", "Toyota"),
    (re.compile(r"(?:أكسنت|اكسنت|accent)", re.I), "هيونداي أكسنت", "Hyundai Accent"),
    (re.compile(r"(?:إلنترا|النترا|elantra)", re.I), "هيونداي إلنترا", "Hyundai Elantra"),
    (re.compile(r"(?:توسان|tucson)", re.I), "هيونداي توسان", "Hyundai Tucson"),
    (re.compile(r"(?:سوناتا|sonata)", re.I), "هيونداي سوناتا", "Hyundai Sonata"),
    (re.compile(r"(?:سانتافي|سانتا\s*في|santa\s*fe)", re.I), "هيونداي سانتافي", "Hyundai Santa Fe"),
    (re.compile(r"(?:هيونداي|هونداي|hyundai)", re.I), "هيونداي", "Hyundai"),
    (re.compile(r"(?:باترول|patrol)", re.I), "نيسان باترول", "Nissan Patrol"),
    (re.compile(r"(?:صني|sunny)", re.I), "نيسان صني", "Nissan Sunny"),
    (re.compile(r"(?:نافارا|navara)", re.I), "نيسان نافارا", "Nissan Navara"),
    (re.compile(r"(?:نيسان|nissan)", re.I), "نيسان", "Nissan"),
    (re.compile(r"(?:ديماكس|دي\s*ماكس|d-?max)", re.I), "إيسوزو ديماكس", "Isuzu D-Max"),
    (re.compile(r"(?:إيسوزو|ايسوزو|دينا|isuzu|npr)", re.I), "إيسوزو", "Isuzu"),
    (re.compile(r"(?:باجيرو|pajero)", re.I), "ميتسوبيشي باجيرو", "Mitsubishi Pajero"),
    (re.compile(r"(?:ميتسوبيشي|mitsubishi|l200)", re.I), "ميتسوبيشي", "Mitsubishi"),
    (re.compile(r"(?:كيا|سيراتو|سبورتاج|ريو|kia|cerato|sportage|rio)", re.I), "كيا", "Kia"),
    (re.compile(r"(?:هوندا|أكورد|سيفيك|honda|accord|civic)", re.I), "هوندا", "Honda"),
    (re.compile(r"(?:سوزوكي|فيتارا|جيمني|suzuki|vitara|jimny)", re.I), "سوزوكي", "Suzuki"),
    (re.compile(r"(?:مرسيدس|أكتروس|اكتروس|mercedes|actros)", re.I), "مرسيدس", "Mercedes-Benz"),
    (re.compile(r"(?:كتربلر|كاتربيلر|caterpillar|\bcat\b)", re.I), "كتربلر (معدات/مولدات)", "Caterpillar (Machinery/Gen)"),
    (re.compile(r"(?:بيركنز|perkins)", re.I), "بيركنز (مولدات)", "Perkins Generator"),
    (re.compile(r"(?:كمنز|كومنز|cummins)", re.I), "كمنز (مولدات/شاحنات)", "Cummins Engine/Gen"),
]

_PART_PATTERNS: list[tuple[str, re.Pattern[str], str, str, str, str]] = [
    (
        "brakes",
        re.compile(r"(?:أقمشة|اقمشة|فحمات|فرامل|هوب(?:ات)?|ديسك\s*فرامل|كليبر|باكم|بريك|brake\s*pad|rotor|caliper|brakes?)", re.I),
        "نظام الفرامل (أقمشة / هوبات)",
        "Brake System (Pads / Rotors)",
        "تأكّد من نظام الدفع (دبل 4WD أو 2WD) ومقاس الجنط لأن مقاس الأقمشة والهوبات يختلف بينهما حتى في نفس الموديل.",
        "Confirm 2WD vs. 4WD drivetrain and wheel rim size—brake pad and rotor dimensions often differ within the same model year.",
    ),
    (
        "filters",
        re.compile(r"(?:فلتر|فلاتر|سيفون|بوجيه|بواجي|شمعات\s*إشعال|زيت\s*مكينة|صيانة\s*دورية|filter|spark\s*plug|oil\s*filter|air\s*filter|fuel\s*filter)", re.I),
        "الفلاتر والصيانة الدورية",
        "Filters & Periodic Service",
        "تحقق من نوع الوقود (بنزين أم ديزل) وحجم المكينة (مثلاً 2.4L أو 2.7L أو 2.8L) قبل اعتماد رقم الفلتر أو البواجي.",
        "Confirm fuel type (petrol vs. diesel) and engine displacement (e.g., 2.4L / 2.7L / 2.8L) before locking in filter or spark-plug SKUs.",
    ),
    (
        "suspension",
        re.compile(r"(?:مساعد(?:ات)?|مقص(?:ات)?|جوز(?:ة|ات)|عفشة|ياي(?:ات)?|دركسون|رمان\s*بلي|مسامير\s*توازن|مسمار\s*توازن|كراسي\s*مكينة|shock|absorber|suspension|control\s*arm|ball\s*joint|bearing|steering)", re.I),
        "العفشة والمساعدات والتعليق",
        "Suspension & Steering",
        "في طرق اليمن الجبلية، راجع الجهة المطلوبة (أمامي/خلفي، يمين/يسار) وما إذا كانت القطعة لطراز دبل (4x4) أو عادي.",
        "Specify exact position (front/rear, LH/RH) and heavy-duty vs. standard 4x4 spec—especially for rugged Yemeni roads.",
    ),
    (
        "engine_cooling",
        re.compile(r"(?:مكينة|محرك|راديتر|رديتر|طرمبة|مضخة|بخاخ(?:ات)?|سير\s*تايمنج|جنزير|قازقيت|كازكيت|وجة\s*راس|ترموستات|تيربو|بستم|شنبر|radiator|water\s*pump|fuel\s*pump|injector|timing\s*belt|gasket|thermostat|turbo|engine)", re.I),
        "المحرك والتبريد والوقود",
        "Engine, Cooling & Fuel",
        "لقطع المحرك والتبريد يُفضّل دائماً مطابقة كود المكينة (Engine Code) ورقم الشاصي، خاصة في طرمبات الديزل والبخاخات والراديتر.",
        "Always cross-check the engine code and 17-char VIN for engine/cooling parts, especially diesel injectors, pumps, and radiator outlets.",
    ),
    (
        "electrical",
        re.compile(r"(?:دينامو|سلف|بطارية|حساس|كويل(?:ات)?|كمبيوتر|ظفيرة|فيوز|شريحة\s*دركسون|alternator|starter|battery|sensor|coil|ecu)", re.I),
        "الكهرباء والحساسات",
        "Electrical & Sensors",
        "تأكّد من عدد أسنان الفيش (Pin Count) وفولتية النظام (12V أو 24V) وصورة الفيش القديم قبل الطلب.",
        "Verify connector pin count, system voltage (12V vs. 24V), and compare a clear photo of the old socket before ordering.",
    ),
    (
        "ac_climate",
        re.compile(r"(?:كمبروسر|مكيف|فريون|ثلاجة\s*مكيف|رديتر\s*مكيف|مروحة\s*مكيف|compressor|condenser|evaporator|\bac\b)", re.I),
        "التكييف والكمبروسر",
        "A/C & Cooling System",
        "قارن عدد مجاري البكرة (Pulley Grooves) ونوع الفيش الكهربائي للكمبروسر، ويفضّل تغيير فلتر الفريون/الرديتر عند استبدال الكمبروسر.",
        "Match pulley groove count and clutch connector type on the A/C compressor, and flush/replace the receiver-drier during installation.",
    ),
    (
        "transmission",
        re.compile(r"(?:قير|جير|كلتش|دسك\s*كلتش|صحن\s*كلتش|فحمة\s*كلتش|باكم\s*كلتش|clutch|gearbox|transmission|flywheel)", re.I),
        "القير والكلتش",
        "Transmission & Clutch",
        "تأكّد من عدد أسنان صحن الكلتش وقطره ونوع القير (عادي أم أوتوماتيك) باستخدام رقم الشاصي.",
        "Verify clutch disc diameter, spline count, and manual vs. automatic gearbox code via VIN.",
    ),
    (
        "body_lighting",
        re.compile(r"(?:صدام|شمعة|اسطب|مرايا|مرآة|كبوت|رفرف|شبك|زجاج|باب|bumper|headlight|taillight|mirror|fender|grille)", re.I),
        "البودي والإنارة الخارجية",
        "Body Panels & Lighting",
        "حدّد الجهة (يمين السائق أم يسار الراكب) وفئة المواصفات (خليجي / سعودي / أمريكي) لأن فيش الشمعات وتصميم الصدام قد يختلفان.",
        "Specify exact side (LH/RH) and regional trim (GCC / US / Euro) since lamp sockets and bumper brackets often differ.",
    ),
    (
        "generator_industrial",
        re.compile(r"(?:مولد|جنريتر|منظم\s*جهد|\bavr\b|حفار|شيول|هيدروليك|معدات\s*ثقيلة|generator|hydraulic|excavator|forklift)", re.I),
        "المولدات والمعدات الصناعية",
        "Generators & Industrial Machinery",
        "للّمولدات والمعدات، شاركنا الرقم التسلسلي للمحرك (Engine Serial) والقدرة (KVA) ورقم القطعة المحفور لمطابقة دقيقة.",
        "For generators & machinery, share the engine serial plate, KVA rating, and stamped part number for exact cross-referencing.",
    ),
]

_CITY_PATTERNS: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"(?:صنعاء|sana'?a)", re.I), "صنعاء", "Sana'a"),
    (re.compile(r"(?:عدن|aden)", re.I), "عدن", "Aden"),
    (re.compile(r"(?:تعز|taiz|ta'izz)", re.I), "تعز", "Ta'izz"),
    (re.compile(r"(?:المكلا|حضرموت|سيئون|mukalla|hadhramaut|seiyun)", re.I), "حضرموت / المكلا", "Hadhramaut / Mukalla"),
    (re.compile(r"(?:إب\b|اب\b|ibb)", re.I), "إب", "Ibb"),
    (re.compile(r"(?:الحديدة|hodeidah|hudaydah)", re.I), "الحديدة", "Hodeidah"),
    (re.compile(r"(?:مأرب|مارب|marib)", re.I), "مأرب", "Marib"),
    (re.compile(r"(?:ذمار|dhamar)", re.I), "ذمار", "Dhamar"),
]


def _strip_md(text: str) -> str:
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text or "")
    cleaned = re.sub(r"\|", " ", cleaned)
    cleaned = re.sub(r"[*_`#>]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()[:950]


def _normalize_screen_key(raw: Any) -> str:
    key = str(raw or "landing").strip().lower().replace("-", "_")
    if not key or key in ("tenanthome", "tenant_home", "agencyhome", "agency_home"):
        return "storefront"
    return key


def _pcm_to_wav(pcm: bytes, sample_rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return buf.getvalue()


async def _synthesize_edge_neural_tts(text: str, accent: str, has_ar: bool) -> tuple[str, str]:
    import edge_tts  # type: ignore

    profile = _EDGE_VOICE_PROFILES.get(accent, _EDGE_VOICE_PROFILES["ye-sanaani"]) if has_ar else _EDGE_VOICE_PROFILES["en"]
    comm = edge_tts.Communicate(
        text,
        voice=profile["voice"],
        rate=profile["rate"],
        pitch=profile["pitch"],
    )
    audio_chunks = bytearray()
    async for chunk in comm.stream():
        if chunk.get("type") == "audio":
            audio_chunks.extend(chunk["data"])
    if not audio_chunks:
        raise RuntimeError(f"Empty audio stream from edge-tts ({profile['voice']})")
    return base64.b64encode(bytes(audio_chunks)).decode("ascii"), profile["voice"]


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
    screen_key = _normalize_screen_key(active_screen)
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
        "platform": PLATFORM_ID,
        "platformId": PLATFORM_ID,
        "actorType": actor_type,
        "userId": user_id,
        "displayName": display_name,
        "displayRoleAr": role_ar,
        "displayRoleEn": role_en,
        "rawRole": raw_role,
        "locale": lang,
        "dialect": norm_accent,
        "workspace_slug": ws_slug,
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


def _extract_domain_signals(
    message: str,
    raw_history: list[Any],
    attachments: list[Any],
) -> dict[str, Any]:
    """Extract vehicle, VIN, OEM, part category, grade, city, and intent cues from current message + recent user history."""
    msg = (message or "").strip()
    recent_user_texts = [
        str(t.get("text") or t.get("content") or "")
        for t in (raw_history[-6:] if isinstance(raw_history, list) else [])
        if isinstance(t, dict) and t.get("role") == "user"
    ]
    combined = " \n ".join([msg, *reversed(recent_user_texts)])

    vin_match = _VIN_RE.search(msg) or _VIN_RE.search(combined)
    vin = vin_match.group(0).upper() if vin_match else None

    oem_candidates: list[str] = []
    for m in _OEM_RE.finditer(msg or combined):
        code = m.group(0).upper()
        if vin and code == vin:
            continue
        if re.fullmatch(r"(?:199\d|20[0-2]\d)", code):
            continue
        if code not in oem_candidates:
            oem_candidates.append(code)
    oem_code = oem_candidates[0] if oem_candidates else None

    vehicle_ar, vehicle_en = None, None
    for pat, v_ar, v_en in _VEHICLE_PATTERNS:
        if pat.search(msg):
            vehicle_ar, vehicle_en = v_ar, v_en
            break
    if not vehicle_ar:
        for pat, v_ar, v_en in _VEHICLE_PATTERNS:
            if pat.search(combined):
                vehicle_ar, vehicle_en = v_ar, v_en
                break

    year_match = _YEAR_RE.search(msg) or _YEAR_RE.search(combined)
    year = year_match.group(1) if year_match else None

    fuel_ar, fuel_en = None, None
    if re.search(r"(?:ديزل|diesel)", combined, re.I):
        fuel_ar, fuel_en = "ديزل", "Diesel"
    elif re.search(r"(?:بنزين|petrol|gasoline)", combined, re.I):
        fuel_ar, fuel_en = "بنزين", "Petrol"
    elif re.search(r"(?:هايبرد|هجين|hybrid)", combined, re.I):
        fuel_ar, fuel_en = "هايبرد", "Hybrid"

    drive_ar, drive_en = None, None
    if re.search(r"(?:دبل|4x4|4wd|دفع\s*رباعي)", combined, re.I):
        drive_ar, drive_en = "دبل 4WD", "4WD"
    elif re.search(r"(?:2wd|دفع\s*خلفي|دفع\s*أمامي|عادي\s*بدون\s*دبل)", combined, re.I):
        drive_ar, drive_en = "2WD", "2WD"

    part_key, part_ar, part_en, part_tip_ar, part_tip_en = None, None, None, None, None
    for p_key, pat, p_ar, p_en, tip_ar, tip_en in _PART_PATTERNS:
        if pat.search(msg):
            part_key, part_ar, part_en, part_tip_ar, part_tip_en = p_key, p_ar, p_en, tip_ar, tip_en
            break
    if not part_key:
        for p_key, pat, p_ar, p_en, tip_ar, tip_en in _PART_PATTERNS:
            if pat.search(combined):
                part_key, part_ar, part_en, part_tip_ar, part_tip_en = p_key, p_ar, p_en, tip_ar, tip_en
                break

    grade_ar, grade_en = None, None
    if re.search(r"(?:أصلي|اصلي|وكالة|وكاله|\boem\b|genuine)", msg, re.I):
        grade_ar, grade_en = "أصلي (OEM)", "OEM Genuine"
    elif re.search(r"(?:بديل|تجاري|درجة\s*أولى|aftermarket)", msg, re.I):
        grade_ar, grade_en = "بديل (Aftermarket)", "Aftermarket"
    elif re.search(r"(?:مستعمل|تشليح|used)", msg, re.I):
        grade_ar, grade_en = "مستعمل / تشليح", "Used"
    elif re.search(r"(?:مجدد|refurbished)", msg, re.I):
        grade_ar, grade_en = "مجدد", "Refurbished"

    city_ar, city_en = None, None
    for pat, c_ar, c_en in _CITY_PATTERNS:
        if pat.search(combined):
            city_ar, city_en = c_ar, c_en
            break

    return {
        "vin": vin,
        "oemCode": oem_code,
        "vehicleAr": vehicle_ar,
        "vehicleEn": vehicle_en,
        "year": year,
        "fuelAr": fuel_ar,
        "fuelEn": fuel_en,
        "driveAr": drive_ar,
        "driveEn": drive_en,
        "partKey": part_key,
        "partAr": part_ar,
        "partEn": part_en,
        "partTipAr": part_tip_ar,
        "partTipEn": part_tip_en,
        "gradeAr": grade_ar,
        "gradeEn": grade_en,
        "cityAr": city_ar,
        "cityEn": city_en,
        "hasAttachment": bool(attachments),
        "attachmentCount": len(attachments) if isinstance(attachments, list) else 0,
        "isGreetingOnly": bool(_GREETING_RE.match(msg)) and not attachments,
        "isComparison": bool(re.search(r"(?:أصلي\s*(?:أم|ام|ولا|أو|مقابل)|مقارنة|الفرق\s+بين|الأفضل|الافضل|oem\s*vs|aftermarket\s*vs|compare|better|difference)", msg, re.I)),
        "isPriceQuery": bool(re.search(r"(?:سعر|أسعار|اسعار|كم\s+سعر|بكم|ميزانية|أرخص|ارخص|تكلفة|price|cost|budget|quote)", msg, re.I)),
        "isMediaGuide": bool(re.search(r"(?:صور|معرض|فيديو|5\s*ميجا|15\s*ثان|gallery|video|5\s*mb|15s|import|استيراد)", msg, re.I)),
        "isWebhookDomain": bool(re.search(r"(?:webhook|hmac|custom\s+domain|dns|unlink|isolation|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل)", msg, re.I)),
        "isStoreOnboarding": bool(re.search(r"(?:تسجيل\s*متجر|فتح\s*متجر|إنشاء\s*متجر|انشاء\s*متجر|تاجر|متجري|onboard|register\s+store|open\s+store)", msg, re.I)),
        "turnCount": len(recent_user_texts) + 1,
    }


def _classify_subagent(
    message: str,
    envelope: dict[str, Any],
    signals: dict[str, Any],
    explicit: str | None = None,
) -> str:
    allowed = set(envelope.get("allowedSubagents") or ["teacher_ai"])
    if explicit and explicit in allowed:
        return explicit
    lower = (message or "").lower()
    if signals.get("vin") or signals.get("oemCode") or any(k in lower for k in ("vin", "chassis", "oem", "part number", "شاصي", "رقم القطع")):
        return "vin_oem_lookup" if "vin_oem_lookup" in allowed else "teacher_ai"
    if signals.get("partKey") or any(k in lower for k in ("fitment", "compatible", "compatibility", "safety", "توافق", "تطابق", "سلامة", "ضمان")):
        return "fitment_caveat" if "fitment_caveat" in allowed else "teacher_ai"
    if any(k in lower for k in ("rfq", "quote", "multi-store", "تسعير", "عرض سعر", "مقارنة المتاجر")):
        return "multi_store_rfq" if "multi_store_rfq" in allowed else "teacher_ai"
    if any(k in lower for k in ("warehouse", "branch", "stock", "inventory", "sku", "مستودع", "فرع", "مخزون", "رف", "جرد")):
        return "inventory_warehouse" if "inventory_warehouse" in allowed else "teacher_ai"
    if _TEACHER_RE.search(message or ""):
        return "teacher_ai"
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
                "promptAr": "عندي رقم شاصي وأحتاج أتحقق من رقم القطعة (OEM) قبل الطلب.",
                "promptEn": "I have a VIN and want to verify the exact OEM part number before ordering.",
                "subagent": "vin_oem_lookup",
            },
            {
                "labelAr": "مقارنة الأصلي مقابل البديل",
                "labelEn": "OEM vs. Aftermarket",
                "promptAr": "أحتاج أقمشة فرامل لهايلوكس 2018 ديزل، هل الأفضل أصلي أم بديل ممتاز؟",
                "promptEn": "I need brake pads for a 2018 Hilux diesel—should I go OEM or quality aftermarket?",
                "subagent": "fitment_caveat",
            },
            {
                "labelAr": "تجهيز طلب تسعيرة متعدد المتاجر",
                "labelEn": "Draft multi-store RFQ",
                "promptAr": "كيف أجهز طلب تسعيرة (RFQ) من عدة متاجر وأقارن الأسعار والضمان؟",
                "promptEn": "How do I prepare a multi-store RFQ and compare store quotes and warranty?",
                "subagent": "multi_store_rfq",
            },
        ]
        actions = [
            {"id": "sp_cli_portal", "kind": "open_screen", "labelAr": "فتح بوابة العملاء", "labelEn": "Open Client Portal", "targetShell": "portal"},
            {"id": "sp_cli_mkt", "kind": "open_screen", "labelAr": "تصفح السوق و VIN", "labelEn": "Open Marketplace", "targetShell": "marketplace"},
            {"id": "sp_cli_next", "kind": "next_step", "labelAr": "الخطوة التالية: فحص التوافق", "labelEn": "Next step: Fitment check", "promptAr": "أعطني قائمة التحقق من تطابق رقم الشاصي وصور القطعة قبل إتمام الطلب.", "promptEn": "Give me the VIN and part-gallery fitment verification checklist before checkout."},
        ]
        return followups, actions

    followups = [
        {
            "labelAr": "أبحث عن قطعة لسيارتي",
            "labelEn": "Find a part for my vehicle",
            "promptAr": "أحتاج أقمشة فرامل أمامية لهايلوكس 2018 ديزل، هل الأفضل أصلي أم تجاري؟",
            "promptEn": "I need front brake pads for a 2018 Hilux diesel—should I choose OEM or aftermarket?",
            "subagent": "fitment_caveat",
        },
        {
            "labelAr": "التحقق برقم الشاصي (VIN) و OEM",
            "labelEn": "Verify VIN & OEM code",
            "promptAr": "كيف أتحقق من رقم الشاصي (VIN) ورقم القطعة (OEM) وصور القطعة قبل الشراء؟",
            "promptEn": "How do I verify 17-char VIN, OEM part numbers, and part photos before buying?",
            "subagent": "vin_oem_lookup",
        },
        (
            {
                "labelAr": "كلّمني باللهجة الصنعانية",
                "labelEn": "Speak in Yemeni Arabic",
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
        {"id": "sp_vis_next", "kind": "next_step", "labelAr": "جولة المعلم الذكي", "labelEn": "Teacher AI guide", "promptAr": "علّمني خطوة بخطوة فحص رقم الشاصي ومقارنة الأصلي بالتجاري.", "promptEn": "Teach me step by step how to verify VIN and compare OEM vs. aftermarket."},
    ]
    return followups, actions


def _build_dynamic_followups(
    signals: dict[str, Any],
    envelope: dict[str, Any],
    intent: str,
    accent: str,
    confirmation_gate: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """Build 2–3 genuinely context-aware follow-up chips tailored to what the user just asked."""
    chips: list[dict[str, Any]] = []
    v_ar = signals.get("vehicleAr")
    v_en = signals.get("vehicleEn")
    yr = signals.get("year")
    p_ar = signals.get("partAr")
    p_en = signals.get("partEn")
    vehicle_label_ar = f"{v_ar} {yr}".strip() if v_ar else (f"موديل {yr}" if yr else "السيارة")
    vehicle_label_en = f"{yr} {v_en}".strip() if v_en else (f"{yr} vehicle" if yr else "the vehicle")
    part_label_ar = p_ar or "القطعة"
    part_label_en = p_en or "the part"

    if confirmation_gate:
        chips.append({
            "labelAr": "مراجعة قائمة فحص التوافق قبل التأكيد",
            "labelEn": "Review fitment checklist first",
            "promptAr": f"أعطني قائمة فحص سريعة لرقم الشاصي و OEM لـ {part_label_ar} قبل أن أؤكد الإجراء.",
            "promptEn": f"Give me a quick VIN & OEM checklist for {part_label_en} before I confirm.",
            "subagent": "fitment_caveat",
        })
        chips.append({
            "labelAr": "تعديل تفاصيل الطلب أو الكمية",
            "labelEn": "Refine specs or quantity",
            "promptAr": f"ساعدني أجهّز المواصفات الكاملة لـ {part_label_ar} ({vehicle_label_ar}) قبل الإرسال.",
            "promptEn": f"Help me finalize the exact specs for {part_label_en} ({vehicle_label_en}) before submitting.",
            "subagent": "multi_store_rfq",
        })
        chips.append({
            "labelAr": "مراجعة شروط الضمان والاستبدال (RMA)",
            "labelEn": "Check warranty & RMA terms",
            "promptAr": f"ما هي شروط الضمان والاستبدال (RMA) التي ينبغي التأكد منها قبل اعتماد {part_label_ar}؟",
            "promptEn": f"Which warranty and RMA return terms should I confirm before approving {part_label_en}?",
            "subagent": "fitment_caveat",
        })
        return chips[:3]

    if intent == "warm_greeting_intake":
        greeting_chips: list[dict[str, Any]] = [
            {
                "labelAr": "أبحث عن قطعة لسيارتي (مثلاً هايلوكس)",
                "labelEn": "Find a part for my vehicle",
                "promptAr": "أحتاج أقمشة فرامل أمامية لهايلوكس 2018 ديزل، هل الأفضل أصلي أم بديل ممتاز؟",
                "promptEn": "I need front brake pads for a 2018 Hilux diesel—should I pick OEM or aftermarket?",
                "subagent": "fitment_caveat",
            },
            {
                "labelAr": "التحقق برقم الشاصي (VIN) و OEM",
                "labelEn": "Verify 17-char VIN & OEM",
                "promptAr": "كيف أتحقق من رقم الشاصي (VIN) ورقم القطعة (OEM) وصور القطعة قبل الشراء؟",
                "promptEn": "How do I verify 17-char VIN, OEM part numbers, and part photos before buying?",
                "subagent": "vin_oem_lookup",
            },
        ]
        if signals.get("greetingWasEnglish"):
            greeting_chips.append({
                "labelAr": "المتابعة بالإنجليزية (Switch to English)",
                "labelEn": "Continue in English",
                "promptAr": "Please continue in English and help me find a spare part by VIN or vehicle model.",
                "promptEn": "Please continue in English and help me find a spare part by VIN or vehicle model.",
                "langSwitch": "en",
                "subagent": "teacher_ai",
            })
        else:
            greeting_chips.append({
                "labelAr": "تجهيز طلب تسعيرة (RFQ) من عدة متاجر",
                "labelEn": "Draft a multi-store RFQ",
                "promptAr": "كيف أجهّز طلب تسعيرة (RFQ) من عدة متاجر لقطع الغيار وأقارن الأسعار والضمان؟",
                "promptEn": "How do I prepare a multi-store RFQ and compare store quotes and warranty?",
                "subagent": "multi_store_rfq",
            })
        return greeting_chips[:3]

    if signals.get("partKey") or signals.get("vehicleAr") or signals.get("vin") or signals.get("oemCode"):
        if not signals.get("vin"):
            chips.append({
                "labelAr": f"كيف أستخرج رقم الشاصي (VIN) لـ {vehicle_label_ar}",
                "labelEn": f"Where to find VIN for {vehicle_label_en}",
                "promptAr": f"وين ألاقي رقم الشاصي (17 خانة) في {vehicle_label_ar} وكيف أتحقق منه؟",
                "promptEn": f"Where do I locate the 17-character VIN on {vehicle_label_en} and verify it?",
                "subagent": "vin_oem_lookup",
            })
        if not signals.get("isComparison"):
            chips.append({
                "labelAr": f"مقارنة الأصلي مقابل البديل لـ {part_label_ar}",
                "labelEn": f"OEM vs. Aftermarket for {part_label_en}",
                "promptAr": f"قارن لي بين الأصلي (OEM) والبديل الممتاز والمستعمل في {part_label_ar} لـ {vehicle_label_ar}.",
                "promptEn": f"Compare OEM, Grade-A aftermarket, and used options for {part_label_en} on {vehicle_label_en}.",
                "subagent": "fitment_caveat",
            })
        else:
            chips.append({
                "labelAr": "كيف أميّز القطعة الأصلية من المقلّدة؟",
                "labelEn": "Spot genuine OEM vs. counterfeit",
                "promptAr": f"ما هي العلامات العملية لتمييز {part_label_ar} الأصلية من المقلدة عند الاستلام؟",
                "promptEn": f"What are practical checks to spot genuine vs. counterfeit {part_label_en} on inspection?",
                "subagent": "fitment_caveat",
            })
        chips.append({
            "labelAr": f"تجهيز طلب تسعيرة (RFQ) لـ {part_label_ar}",
            "labelEn": f"Prepare RFQ for {part_label_en}",
            "promptAr": f"ساعدني أجهّز طلب تسعيرة من عدة متاجر لـ {part_label_ar} لـ {vehicle_label_ar} مع شروط الضمان.",
            "promptEn": f"Help me prepare a multi-store RFQ for {part_label_en} ({vehicle_label_en}) with warranty terms.",
            "subagent": "multi_store_rfq",
        })
        return chips[:3]

    if signals.get("isMediaGuide") or intent == "teacher_parts_media_import":
        return [
            {
                "labelAr": "أفضل زوايا تصوير القطعة ورقم OEM",
                "labelEn": "Best photo angles for OEM stamps",
                "promptAr": "ما هي أفضل 4 صور ألتقطها لقطعة الغيار عشان الورش تتأكد من التوافق بسرعة؟",
                "promptEn": "What are the best 4 photo angles to help workshops verify part fitment quickly?",
                "subagent": "teacher_ai",
            },
            {
                "labelAr": "تنظيم أعمدة ملف CSV لاستيراد الكتالوج",
                "labelEn": "CSV columns for catalog import",
                "promptAr": "ما هي الأعمدة الأساسية المطلوبة في ملف CSV لاستيراد قطع الغيار وأرقام OEM؟",
                "promptEn": "Which core CSV columns are required for importing spare parts and OEM codes?",
                "subagent": "inventory_warehouse",
            },
            {
                "labelAr": "توزيع المخزون بين الفروع والرفوف",
                "labelEn": "Multi-branch stock & bins",
                "promptAr": "كيف أوزّع الكميات بين الفروع والمستودعات وأقارن توفرها عند طلب التسعيرة؟",
                "promptEn": "How do I organize stock across branches/bins and compare availability for RFQs?",
                "subagent": "inventory_warehouse",
            },
        ]

    if signals.get("isWebhookDomain") or intent == "teacher_webhooks_domains_isolation":
        return [
            {
                "labelAr": "اختبار توقيع HMAC-SHA256 للويب هوك",
                "labelEn": "Verify Webhook HMAC-SHA256",
                "promptAr": "اشرح لي كيف أتحقق من توقيع HMAC-SHA256 في X-Platform-Signature عند استلام الويب هوك.",
                "promptEn": "Explain how to verify the X-Platform-Signature HMAC-SHA256 header on webhook events.",
                "subagent": "teacher_ai",
            },
            {
                "labelAr": "خطوات فحص DNS وربط النطاق المخصص",
                "labelEn": "DNS & custom domain verification",
                "promptAr": "ما هي سجلات DNS المطلوبة لربط النطاق المخصص لمتجري وكيف أتحقق منها؟",
                "promptEn": "Which DNS records are required to link and verify my store custom domain?",
                "subagent": "teacher_ai",
            },
            {
                "labelAr": "مراجعة عزل المساحات وسجل التدقيق",
                "labelEn": "Workspace isolation & audit trail",
                "promptAr": "كيف يضمن النظام عزل مفاتيح الويب هوك والنطاقات المخصصة لكل متجر؟",
                "promptEn": "How does workspace isolation protect each store's webhook secrets and custom domains?",
                "subagent": "teacher_ai",
            },
        ]

    if signals.get("hasAttachment"):
        return [
            {
                "labelAr": "إدخال رقم الشاصي (VIN) مع الصورة",
                "labelEn": "Add VIN with this photo",
                "promptAr": "أريد إضافة رقم الشاصي وموديل السيارة لمطابقة الصورة المرفقة بدقة.",
                "promptEn": "I want to add my vehicle VIN and model year to match the attached part photo.",
                "subagent": "vin_oem_lookup",
            },
            {
                "labelAr": "مقارنة خيارات الأصلي والبديل لهذه القطعة",
                "labelEn": "Compare OEM vs. aftermarket",
                "promptAr": "ما الفرق بين الأصلي والبديل الممتاز لهذه القطعة وأيهما أنسب؟",
                "promptEn": "What is the difference between OEM and aftermarket for this part, and which is safer?",
                "subagent": "fitment_caveat",
            },
            {
                "labelAr": "تجهيز طلب تسعيرة (RFQ) بالصورة",
                "labelEn": "Draft RFQ with part photo",
                "promptAr": "كيف أرفق هذه الصورة في طلب تسعيرة (RFQ) لعدة متاجر؟",
                "promptEn": "How do I attach this photo to a multi-store RFQ request?",
                "subagent": "multi_store_rfq",
            },
        ]

    fallback_followups, _ = _grounded_chips(envelope, accent)
    return fallback_followups[:3]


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
    signals: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    text = (message or "").strip()
    if not text:
        return None
    ws = envelope.get("workspaceLabel") or "SpareParts-YE"
    role_label = envelope.get("displayRoleAr") if is_ar else envelope.get("displayRoleEn")
    sig = signals or {}
    for intent, pattern, title_ar, title_en, target_shell in _WRITE_GATE_RULES:
        if pattern.search(text):
            fields = [
                {"labelAr": "الأمر المستخرج", "labelEn": "Extracted Intent", "value": intent},
                {"labelAr": "المتجر / مساحة العمل", "labelEn": "Store / Workspace", "value": ws},
                {"labelAr": "الدور", "labelEn": "Role", "value": str(role_label or "Member")},
            ]
            if sig.get("vehicleAr") or sig.get("partAr"):
                summary_target = " · ".join(
                    x for x in [sig.get("partAr") if is_ar else sig.get("partEn"), sig.get("vehicleAr") if is_ar else sig.get("vehicleEn"), sig.get("year")] if x
                )
                if summary_target:
                    fields.append({"labelAr": "القطعة / المركبة", "labelEn": "Part / Vehicle", "value": summary_target[:60]})
            return {
                "required": True,
                "intent": intent,
                "titleAr": title_ar,
                "titleEn": title_en,
                "summaryAr": f"تم رصد أمر كتابة/تشغيل داخل ({ws}): «{text[:180]}». لن يتم إرسال RFQ أو تعديل المخزون أو ترحيل أي فاتورة تلقائياً قبل تأكيدك الصريح والتحقق من رقم الشاصي (VIN) و OEM.",
                "summaryEn": f"Detected write/operational command in ({ws}): \"{text[:180]}\". No RFQ, stock update, or invoice mutation will be committed without your explicit confirmation and VIN/OEM check.",
                "targetShell": target_shell,
                "safetyTier": "confirmation_required",
                "fields": fields,
            }
    return None


def _build_execution_trace(
    *,
    intent: str,
    subagent: str,
    envelope: dict[str, Any],
    accent: str,
    signals: dict[str, Any],
    confirmation_gate: dict[str, Any] | None,
    model_used: str,
    reasoning_steps_ar: list[str] | None = None,
    reasoning_steps_en: list[str] | None = None,
    rbac_blocked: bool = False,
) -> dict[str, Any]:
    sub_meta = _SUBAGENTS.get(subagent, _SUBAGENTS["teacher_ai"])
    accent_meta = _ACCENT_STYLES.get(accent, _ACCENT_STYLES["ye-sanaani"])

    ctx_ar: list[str] = [
        f"الدور: {envelope['displayRoleAr']}",
        f"المساحة: {envelope['workspaceLabel']}",
        f"الشاشة: {envelope['activeScreenLabelAr']}",
        f"اللهجة: {accent_meta['label_ar']}",
    ]
    ctx_en: list[str] = [
        f"Role: {envelope['displayRoleEn']}",
        f"Workspace: {envelope['workspaceLabel']}",
        f"Screen: {envelope['activeScreenLabelEn']}",
        f"Dialect: {accent_meta['label_en']}",
    ]
    if signals.get("vehicleAr"):
        v_str_ar = " ".join(x for x in [signals.get("vehicleAr"), signals.get("year"), signals.get("fuelAr"), signals.get("driveAr")] if x)
        v_str_en = " ".join(x for x in [signals.get("year"), signals.get("vehicleEn"), signals.get("fuelEn"), signals.get("driveEn")] if x)
        ctx_ar.append(f"المركبة: {v_str_ar}")
        ctx_en.append(f"Vehicle: {v_str_en}")
    if signals.get("partAr"):
        ctx_ar.append(f"القطعة: {signals['partAr']}")
        ctx_en.append(f"Part: {signals['partEn']}")
    if signals.get("vin"):
        ctx_ar.append(f"VIN: {signals['vin']}")
        ctx_en.append(f"VIN: {signals['vin']}")
    if signals.get("oemCode"):
        ctx_ar.append(f"OEM: {signals['oemCode']}")
        ctx_en.append(f"OEM: {signals['oemCode']}")
    if signals.get("gradeAr"):
        ctx_ar.append(f"الفئة: {signals['gradeAr']}")
        ctx_en.append(f"Grade: {signals['gradeEn']}")
    if signals.get("cityAr"):
        ctx_ar.append(f"المدينة: {signals['cityAr']}")
        ctx_en.append(f"Location: {signals['cityEn']}")
    if signals.get("hasAttachment"):
        ctx_ar.append(f"مرفقات: {signals['attachmentCount']} ملف/صورة")
        ctx_en.append(f"Attachments: {signals['attachmentCount']} file(s)")

    if rbac_blocked:
        safety_tier = "restricted_denied"
        gate_status = "rbac_blocked"
        gate_ar = "محجوب حسب صلاحية الجلسة"
        gate_en = "RBAC Restricted"
    elif confirmation_gate:
        safety_tier = "confirmation_required"
        gate_status = "pending_confirmation"
        gate_ar = "بانتظار تأكيدك الصريح"
        gate_en = "Confirmation Required"
    elif subagent == "teacher_ai":
        safety_tier = "guided_walkthrough"
        gate_status = "clear_read_only"
        gate_ar = "إرشاد تفاعلي آمن (قراءة فقط)"
        gate_en = "Guided Read-Only"
    else:
        safety_tier = "read_only"
        gate_status = "clear_read_only"
        gate_ar = "استشارة آمنة (بدون تعديل تلقائي)"
        gate_en = "Safe Read-Only"

    default_steps_ar = [
        f"تحليل سياق الجلسة الموثّق ({envelope['displayRoleAr']} · {envelope['workspaceLabel']} · {envelope['activeScreenLabelAr']}).",
        f"تصنيف الطلب نحو «{sub_meta['labelAr']}» واستخراج إشارات المركبة/القطعة المتوفرة.",
        "فحص بوابة التأكيد والتوافق (VIN / OEM) لضمان عدم تنفيذ أي تعديل أو طلب تلقائي دون موافقتك.",
        f"صياغة إجابة عملية ودودة بلهجة ({accent_meta['label_ar']}) مع خطوات تالية مخصصة.",
    ]
    default_steps_en = [
        f"Verified server context envelope ({envelope['displayRoleEn']} · {envelope['workspaceLabel']} · {envelope['activeScreenLabelEn']}).",
        f"Routed request to {sub_meta['labelEn']} and extracted available vehicle, VIN/OEM, and part signals.",
        "Evaluated write-action confirmation gate and fitment safety caveats (no auto-commit).",
        f"Prepared structured guidance in {accent_meta['label_en']} with tailored follow-up options.",
    ]

    steps_ar = [str(s).strip()[:220] for s in (reasoning_steps_ar or default_steps_ar) if str(s).strip()][:4]
    steps_en = [str(s).strip()[:220] for s in (reasoning_steps_en or default_steps_en) if str(s).strip()][:4]

    return {
        "platform": PLATFORM_ID,
        "workspace_slug": envelope["workspaceSlug"],
        "intent": confirmation_gate["intent"] if confirmation_gate else intent,
        "subagent": subagent,
        "subagentLabelAr": sub_meta["labelAr"],
        "subagentLabelEn": sub_meta["labelEn"],
        "activeRoleAr": envelope["displayRoleAr"],
        "activeRoleEn": envelope["displayRoleEn"],
        "workspaceLabel": envelope["workspaceLabel"],
        "activeScreen": envelope["activeScreen"],
        "activeScreenLabelAr": envelope["activeScreenLabelAr"],
        "activeScreenLabelEn": envelope["activeScreenLabelEn"],
        "targetRouteOrModal": f"/{confirmation_gate['targetShell']}" if confirmation_gate else envelope["activeRoute"],
        "safetyTier": safety_tier,
        "gateStatus": gate_status,
        "gateStatusLabelAr": gate_ar,
        "gateStatusLabelEn": gate_en,
        "contextSignalsAr": ctx_ar,
        "contextSignalsEn": ctx_en,
        "reasoningStepsAr": steps_ar,
        "reasoningStepsEn": steps_en,
        "modelUsed": model_used,
        "identityScope": f"{envelope['displayRoleEn']} ({envelope['actorType']})",
        "workspaceScope": f"{envelope['workspaceLabel']} · {envelope['activeScreen']}",
        "parameters": {
            "model": model_used,
            "screen": envelope["activeScreen"],
            "accent": accent,
            "fitmentCaveatRequired": True,
            "confirmationRequired": bool(confirmation_gate),
        },
    }


def _build_humanized_specialist_reply(
    user_text: str,
    is_ar: bool,
    accent: str,
    envelope: dict[str, Any],
    subagent: str,
    signals: dict[str, Any],
    confirmation_gate: dict[str, Any] | None = None,
) -> dict[str, Any]:
    style = _ACCENT_STYLES.get(accent, _ACCENT_STYLES["ye-sanaani"])
    opener_ar = str(style["opener_ar"])
    closer_ar = str(style["closer_ar"])
    sub_meta = _SUBAGENTS.get(subagent, _SUBAGENTS["teacher_ai"])
    ws = envelope["workspaceLabel"]
    _, actions = _grounded_chips(envelope, accent)

    v_ar = signals.get("vehicleAr")
    v_en = signals.get("vehicleEn")
    yr = signals.get("year")
    fuel_ar = signals.get("fuelAr")
    fuel_en = signals.get("fuelEn")
    drive_ar = signals.get("driveAr")
    drive_en = signals.get("driveEn")
    p_ar = signals.get("partAr")
    p_en = signals.get("partEn")
    vin = signals.get("vin")
    oem = signals.get("oemCode")
    city_ar = signals.get("cityAr")
    city_en = signals.get("cityEn")
    grade_ar = signals.get("gradeAr")
    grade_en = signals.get("gradeEn")

    vehicle_full_ar = " ".join(x for x in [v_ar, yr, fuel_ar, drive_ar] if x)
    vehicle_full_en = " ".join(x for x in [yr, v_en, fuel_en, drive_en] if x)

    missing_ar: list[str] = []
    missing_en: list[str] = []
    if not v_ar:
        missing_ar.append("**نوع السيارة والموديل** (مثلاً: تويوتا هايلوكس 2018)")
        missing_en.append("**Vehicle make, model & year** (e.g., 2018 Toyota Hilux)")
    elif not yr:
        missing_ar.append("**سنة الصنع** (مثلاً: 2018 أو 2020)")
        missing_en.append("**Model year** (e.g., 2018 or 2020)")
    if not vin:
        missing_ar.append("**رقم الشاصي (VIN — 17 خانة)** للتطابق الدقيق 100%")
        missing_en.append("**17-character VIN** for exact fitment matching")
    if not oem:
        missing_ar.append("**رقم القطعة المحفور (OEM)** أو صورة واضحة للقطعة القديمة إن وُجدت")
        missing_en.append("**Stamped OEM part number** or a clear photo of the old part (if available)")
    if not grade_ar:
        missing_ar.append("**تفضيلك:** جديد أصلي وكالة، بديل درجة أولى، أم مستعمل نظيف")
        missing_en.append("**Condition preference:** Genuine OEM, Grade-A aftermarket, or clean used")
    if not city_ar:
        missing_ar.append("**موقعك / المدينة** (صنعاء، عدن، تعز، حضرموت...) وميزانيتك التقريبية")
        missing_en.append("**Your city/location** (Sana'a, Aden, Ta'izz, Hadhramaut...) & target budget")

    reasoning_ar: list[str] | None = None
    reasoning_en: list[str] | None = None

    # 1. Write-command confirmation gate response (always warm and transparent)
    if confirmation_gate:
        intent = confirmation_gate["intent"]
        if is_ar:
            reply = (
                f"{opener_ar}\n\n"
                f"جهّزت لك بطاقة **بوابة التأكيد** أدناه قبل تنفيذ **{confirmation_gate['titleAr']}** داخل **{ws}**.\n\n"
                "### قبل أن تضغط «تأكيد وفتح الشاشة»:\n"
                "1. راجع **الأمر المستخرج** و**المتجر/المساحة** في البطاقة.\n"
                "2. تأكّد من وجود **رقم الشاصي (VIN)** أو **رقم القطعة (OEM)** ومطابقة الصور لتجنّب أي اختلاف في المقاس أو الفيش.\n"
                "3. إذا أردت تعديل الكمية أو إضافة تفاصيل السيارة، اضغط **تعديل** وسأرتبها معك فوراً.\n\n"
                "> **ضمان الأمان:** لا يتم إرسال أي طلب تسعيرة (RFQ) أو تعديل مخزون أو فاتورة تلقائياً من المحادثة دون تأكيدك الصريح."
            )
        else:
            reply = (
                f"Got it—I've opened the **{confirmation_gate['titleEn']}** card below before anything happens in **{ws}**.\n\n"
                "### Quick check before you click **Confirm & Open**:\n"
                "1. Verify the **extracted intent** and **store/workspace** in the confirmation card.\n"
                "2. Double-check your **17-char VIN** or **OEM part number** so fitment matches cleanly.\n"
                "3. Need to tweak quantities or specs? Click **Edit** and we'll refine it together.\n\n"
                "> **Safety guard:** No RFQ, stock change, or invoice is ever auto-committed from chat without your explicit approval."
            )
        reasoning_ar = [
            f"رصدتُ نية تنفيذ/كتابة ({intent}) داخل ({ws}).",
            "أوقفتُ التنفيذ التلقائي وفعّلتُ بوابة التأكيد التفاعلية لحماية المخزون والطلبات.",
            "أضفتُ تذكير فحص رقم الشاصي (VIN) و OEM قبل فتح الشاشة المستهدفة.",
        ]
        reasoning_en = [
            f"Detected write/operational intent ({intent}) in ({ws}).",
            "Blocked auto-commit and triggered the interactive Confirmation Gate.",
            "Included VIN/OEM fitment verification reminders before opening the target screen.",
        ]

    # 2. Pure greeting (warm human welcome honouring the selected dialect & optional English note)
    elif signals.get("isGreetingOnly"):
        intent = "warm_greeting_intake"
        if is_ar:
            en_toggle_note = (
                "\n\n*(ولو تحب نكمل بالإنجليزية، اضغط زر **EN** بالأعلى أو اختر خيار المتابعة بالإنجليزية أدناه!)*"
                if signals.get("greetingWasEnglish")
                else ""
            )
            reply = (
                f"{style['greeting_ar']}\n\n"
                f"{style['greeting_body_ar']}"
                f"{en_toggle_note}"
            )
        else:
            reply = (
                "Hello and welcome! I'm your **SpareParts-YE** auto-parts specialist & interactive **Teacher AI**.\n\n"
                "Tell me what you're working on today—share your vehicle make/model/year, a **17-char VIN**, an **OEM part number**, or snap a part photo, and I'll help you verify fitment, compare OEM vs. aftermarket options, or prepare a multi-store RFQ."
            )
        reasoning_ar = [
            f"تعرّفتُ على تحية ترحيبية مع تفعيل لهجة ({style['label_ar']}) على شاشة ({envelope['activeScreenLabelAr']}).",
            "التزمتُ باللهجة المختارة وصغتُ رداً بشرياً دافئاً بدل القوائم الجافة مع إتاحة التبديل للإنجليزية عند الرغبة.",
            "جهّزتُ 3 خيارات متابعة تفاعلية لتحديد القطعة أو فحص رقم الشاصي مباشرة.",
        ]
        reasoning_en = [
            f"Identified greeting with active dialect ({style['label_en']}) on ({envelope['activeScreenLabelEn']}).",
            "Honored the selected dialect with a warm conversational greeting and optional English switch.",
            "Prepared 3 tailored intake chips for part search, VIN lookup, or language switching.",
        ]

    # 3. Attached part photo / PDF analysis guidance
    elif signals.get("hasAttachment") and not (p_ar or vin or oem):
        intent = "part_photo_fitment_intake"
        if is_ar:
            reply = (
                f"{opener_ar}\n\n"
                "استلمتُ **صورة/ملف القطعة المرفقة** بنجاح. حتى نطابقها لك بدقة 100% دون أي مخاطرة في التركيب:\n\n"
                "1. **قراءة الرقم المحفور (OEM):** إذا كان على القطعة أو الكرتون رقم محفور (مثل `04465-0K240` أو `90915-YZZD2`) اكتبه لي أو التقط له صورة قريبة.\n"
                "2. **زوايا التثبيت والفيش:** قارن عدد مسامير التثبيت أو أسنان الفيش مع القطعة الجديدة قبل الاعتماد.\n"
                "3. **استكمال البيانات السريعة:** أخبرني بـ " + "، و".join(missing_ar[:3]) + ".\n\n"
                "> **تنبيه التوافق:** نراجع دائماً تطابق رقم الشاصي (VIN) وصور الزوايا مع المتجر أو الميكانيكي قبل الشراء.\n\n"
                f"{closer_ar}"
            )
        else:
            reply = (
                "I received your **attached part photo/file**. To verify a 100% accurate match before you buy:\n\n"
                "1. **Stamped OEM Code:** Share any stamped/label code (e.g., `04465-0K240`) if it isn't sharp in the photo.\n"
                "2. **Mounting & Connectors:** Compare bolt-hole spacing, bracket shape, and pin count with the store's gallery/15s video.\n"
                "3. **Quick details to narrow it down:** Please share " + ", ".join(missing_en[:3]) + ".\n\n"
                "> **Fitment caveat:** Always confirm final VIN/OEM compatibility with the quoting store or a certified mechanic before installation."
            )
        reasoning_ar = [
            f"رصدتُ إرفاق ({signals['attachmentCount']}) صورة/ملف لقطعة غيار.",
            "حدّدتُ خطوات مطابقة الرقم المحفور (OEM) وزوايا التثبيت، وطلبتُ بيانات المركبة الناقصة لتأكيد التوافق.",
        ]
        reasoning_en = [
            f"Detected ({signals['attachmentCount']}) attached part image/file.",
            "Outlined OEM stamp & connector checks and requested missing vehicle specs for exact fitment.",
        ]

    # 4. Specific auto-parts / vehicle / VIN / OEM / comparison consultation!
    elif p_ar or v_ar or vin or oem or signals.get("isComparison"):
        intent = (
            "part_comparison_oem_vs_aftermarket"
            if signals.get("isComparison")
            else ("vin_oem_verification" if (vin or oem) else "parts_fitment_consultation")
        )
        subject_ar = " — ".join(x for x in [p_ar, vehicle_full_ar] if x) or "قطعة الغيار المطلوبة"
        subject_en = " — ".join(x for x in [p_en, vehicle_full_en] if x) or "Your Requested Part"

        if is_ar:
            parts_lines: list[str] = [f"{opener_ar}\n"]
            if vin or oem:
                code_badges = " · ".join(
                    x for x in ([f"رقم الشاصي `{vin}`" if vin else None, f"رقم القطعة `{oem}`" if oem else None]) if x
                )
                parts_lines.append(f"ممتاز! رصدتُ بياناتك ({code_badges}) لـ **{subject_ar}**.")
            else:
                parts_lines.append(f"فهمت طلبك بخصوص **{subject_ar}** — إليك الخلاصة العملية من واقع الورش وسوق القطع في اليمن:")

            if signals.get("isComparison") or p_ar:
                parts_lines.append(
                    "\n| الخيار | الجودة والعمر | الأنسب لـ |\n"
                    "| --- | --- | --- |\n"
                    "| **أصلي وكالة (OEM)** | أعلى ثبات وأمان وضمان تطابق تام | قطع السلامة والمحرك (فرامل، تايمنج، بخاخات، حساسات) |\n"
                    "| **بديل درجة أولى (Aftermarket)** | ممتاز بسعر أوفر (ياباني/كوري/تايلندي موثوق) | الصيانة الدورية والفلاتر وبعض قطع العفشة والبودي |\n"
                    "| **مستعمل نظيف (تشليح)** | اقتصادي لكن يحتاج فحصاً بصرياً دقيقاً | قطع البودي أو أجزاء ميكانيكية غير استهلاكية |\n"
                )

            parts_lines.append("### خطوات عملية أنصحك بها الآن:")
            step_num = 1
            if signals.get("partTipAr"):
                parts_lines.append(f"{step_num}. **ملاحظة فنية مهمة لـ {p_ar}:** {signals['partTipAr']}")
                step_num += 1
            if vin:
                parts_lines.append(f"{step_num}. **تأكيد رقم الشاصي `{vin}`:** استخدمه في البحث داخل **السوق الشامل** أو أرفقه في طلب التسعيرة (RFQ) ليطابق المتجر الكتالوج الرسمي (EPC).")
                step_num += 1
            if oem:
                parts_lines.append(f"{step_num}. **مطابقة الرقم `{oem}`:** راجع الصور القريبة للرقم المحفور وفيديو **15 ثانية HD** داخل بطاقة القطعة قبل الاعتماد.")
                step_num += 1
            parts_lines.append(f"{step_num}. **مقارنة عروض المتاجر:** اطلب تسعيرة (RFQ) من أكثر من متجر وقارن **السعر + التوفر في الفرع الأقرب" + (f" ({city_ar})" if city_ar else "") + " + سياسة الاستبدال (RMA)**.")

            if missing_ar:
                parts_lines.append("\n### حتى أضبط لك الترشيح والتسعيرة بدقة أكبر، أخبرني بـ:")
                for item in missing_ar[:3]:
                    parts_lines.append(f"- {item}")

            parts_lines.append("\n> **تنبيه التوافق والسلامة:** لا يُعتمد الشراء أو إرسال الـ RFQ تلقائياً — تأكّد دائماً من تطابق رقم الشاصي (VIN) ورقم OEM مع البائع أو فني ميكانيكي معتمد قبل التركيب.")
            reply = "\n".join(parts_lines)
        else:
            parts_lines_en: list[str] = [f"Happy to help with **{subject_en}**! Here is the practical workshop breakdown:"]
            if vin or oem:
                code_badges_en = " · ".join(
                    x for x in ([f"VIN `{vin}`" if vin else None, f"OEM `{oem}`" if oem else None]) if x
                )
                parts_lines_en.append(f"\nI picked up your reference ({code_badges_en})—great start for exact matching.")

            if signals.get("isComparison") or p_en:
                parts_lines_en.append(
                    "\n| Option | Reliability & Fit | Best Used For |\n"
                    "| --- | --- | --- |\n"
                    "| **Genuine OEM** | Highest safety & exact spec match | Safety & powertrain (brakes, timing, injectors, sensors) |\n"
                    "| **Grade-A Aftermarket** | Strong value from trusted brands | Periodic service, filters, select suspension & body parts |\n"
                    "| **Clean Used** | Budget-friendly; inspect closely | Body panels or non-wear mechanical assemblies |\n"
                )

            parts_lines_en.append("### Recommended next steps:")
            step_num = 1
            if signals.get("partTipEn"):
                parts_lines_en.append(f"{step_num}. **Technical fitment tip ({p_en}):** {signals['partTipEn']}")
                step_num += 1
            if vin:
                parts_lines_en.append(f"{step_num}. **Verify VIN `{vin}`:** Include it in Marketplace search or your multi-store RFQ so stores cross-check the official EPC catalog.")
                step_num += 1
            if oem:
                parts_lines_en.append(f"{step_num}. **Cross-check OEM `{oem}`:** Inspect stamped code photos and the **15s HD** part clip before confirming.")
                step_num += 1
            parts_lines_en.append(f"{step_num}. **Compare store quotes:** Run a multi-store RFQ to compare price, branch availability" + (f" near {city_en}" if city_en else "") + ", and RMA warranty.")

            if missing_en:
                parts_lines_en.append("\n### To narrow this down to the exact SKU, could you share:")
                for item in missing_en[:3]:
                    parts_lines_en.append(f"- {item}")

            parts_lines_en.append("\n> **Fitment & safety caveat:** Orders and RFQs are never auto-committed—always confirm final VIN and OEM part-number fitment with the store or a certified mechanic before installation.")
            reply = "\n".join(parts_lines_en)

        reasoning_ar = [
            f"استخرجتُ إشارات الطلب ({subject_ar}) من المحادثة الحالية والسياق.",
            "قارنتُ خيارات الأصلي (OEM) مقابل البديل والمستعمل مع ملاحظة فنية مخصصة لفئة القطعة.",
            f"حدّدتُ البيانات الناقصة ({len(missing_ar)} عناصر) لطرح أسئلة توضيحية قصيرة بدل التخمين.",
            "أضفتُ تنبيه التوافق الإلزامي وخطوات تالية ديناميكية مرتبطة بسؤالك.",
        ]
        reasoning_en = [
            f"Extracted vehicle/part signals ({subject_en}) from the prompt and recent context.",
            "Structured OEM vs. aftermarket vs. used trade-offs with category-specific fitment guidance.",
            f"Identified {len(missing_en)} missing confirmation detail(s) to ask targeted clarifying questions.",
            "Applied mandatory fitment caveat and tailored follow-up chips.",
        ]

    # 5. Part media / CSV import / 5MB 15s HD video walkthrough
    elif signals.get("isMediaGuide"):
        intent = "teacher_parts_media_import"
        if is_ar:
            reply = (
                f"{opener_ar}\n\n"
                f"### دليل المعلم الذكي — استيراد الكتالوج ومعرض الصور وفيديو 5 MB / 15s ({ws})\n"
                "1. **استيراد الكتالوج (CSV):** من **مساحة عمل المتجر** ارفع ملف القطع شاملاً رقم **OEM**، العلامة التجارية، الدرجة (`OEM` / `Aftermarket` / `Used`)، والمستودع/الفرع.\n"
                "2. **التحقق بالصور الواضحة:** أضف صوراً حقيقية لرقم القطعة المحفور، الملصق/الكرتون، وزوايا التركيب أو الفيش.\n"
                "3. **فيديو HD-first (حتى 5 ميجا / 15 ثانية):** عند رفع مقطع للقطعة، يضغطه النظام تلقائياً بجودة HD واضحة حتى يتأكد الميكانيكي من سلامة القطعة قبل الشراء.\n"
                "4. **مزامنة مخزون الفروع:** وزّع الكميات على الفروع والرفوف (Bins) لتظهر بدقة في السوق وطلبات الـ RFQ.\n\n"
                "هل تود أن نفتح **مساحة عمل المتجر** الآن، أم أعرض لك **أعمدة ملف CSV القياسية**؟"
            )
        else:
            reply = (
                f"### Teacher AI Guide — Catalog Imports, Galleries & 5 MB / 15s HD Video ({ws})\n"
                "1. **CSV Catalog Import:** From **Store ERP Workspace**, import SKUs with **OEM numbers**, brand, grade (`OEM` / `Aftermarket` / `Used`), and branch/bin.\n"
                "2. **Sharp Verification Photos:** Upload clear shots of stamped OEM codes, packaging labels, and mounting/connector angles.\n"
                "3. **5 MB / 15s HD-First Video:** Clips are automatically compressed HD-first so workshops inspect real part condition before ordering.\n"
                "4. **Multi-Branch Stock Sync:** Assign quantities per warehouse/bin for live marketplace & RFQ accuracy.\n\n"
                "Would you like to open **Store ERP** now, or review the **recommended CSV columns**?"
            )
        reasoning_ar = [
            "صنّفتُ السؤال كطلب إرشاد للمعلم الذكي حول وسائط القطع (5 MB / 15s HD) واستيراد الكتالوج.",
            f"ربطتُ الخطوات بمساحة العمل الحالية ({ws}) مع خطوة تالية عملية.",
        ]
        reasoning_en = [
            "Classified query as Teacher AI walkthrough for catalog import & 5 MB / 15s HD part media.",
            f"Scoped steps to active workspace ({ws}) with actionable next-step prompts.",
        ]

    # 6. Multi-store RFQ guidance
    elif subagent == "multi_store_rfq" or re.search(r"(?:rfq|quote|تسعير|عرض\s*سعر)", user_text or "", re.I):
        intent = "multi_store_rfq_guide"
        if is_ar:
            reply = (
                f"{opener_ar}\n\n"
                "### كيف تحصل على أفضل تسعيرة من عدة متاجر (Multi-Store RFQ)؟\n"
                "1. **اكتب المواصفات بدقة:** اذكر نوع السيارة والموديل، **رقم الشاصي (VIN — 17 خانة)**، والقطع المطلوبة مع الكمية والدرجة المفضلة (أصلي/بديل/مستعمل).\n"
                "2. **أرفق صورة القطعة القديمة:** زر الكاميرا يختصر الوقت ويمنع أخطاء التطابق بين الفئات.\n"
                "3. **قارن العروض بذكاء:** لا تقارن السعر فقط — راجع **توفر القطعة في مدينتك، مدة التوصيل، وسياسة الاستبدال (RMA)**.\n"
                "4. **بوابة التأكيد الآمنة:** لن يُرسل الطلب أو يُعتمد أي عرض إلا بعد مراجعتك وتأكيدك الصريح.\n\n"
                "إذا أحببت، اكتب لي **نوع السيارة واسم القطعة** الآن لأساعدك في صياغة طلب التسعيرة جاهزاً!"
            )
        else:
            reply = (
                "### How to get the best quotes via **Multi-Store RFQ**:\n"
                "1. **List exact specs:** Include make/model/year, **17-char VIN**, quantities, and preferred grade (OEM / Aftermarket / Used).\n"
                "2. **Snap a quick photo:** A close-up of the old part or stamped OEM code prevents trim mismatches.\n"
                "3. **Compare full value:** Weigh price alongside **branch availability, delivery time, and RMA warranty**.\n"
                "4. **Confirmation-gated submit:** Nothing is sent or ordered without your explicit approval.\n\n"
                "Share your **vehicle & part name** right here and I'll help draft a clean RFQ specification!"
            )
        reasoning_ar = [
            "وجّهتُ الطلب إلى وحدة طلبات التسعيرة متعددة المتاجر (Multi-Store RFQ).",
            "قدّمتُ خطوات تجهيز RFQ احترافي مع عرض المساعدة التفاعلية في صياغته.",
        ]
        reasoning_en = [
            "Routed request to Multi-Store RFQ specialist.",
            "Provided practical RFQ drafting steps and invited vehicle/part details to draft interactively.",
        ]

    # 7. Inventory & warehouse ops
    elif subagent == "inventory_warehouse":
        intent = "inventory_multi_branch_guide"
        if is_ar:
            reply = (
                f"{opener_ar}\n\n"
                f"### إدارة المخزون ومقارنة الفروع ({ws})\n"
                "1. **تتبع الفروع والرفوف (Bins):** قارن الكميات المتاحة في كل فرع وموقع الرف قبل تأكيد عروض الـ RFQ.\n"
                "2. **تنبيهات النواقص وإعادة الطلب:** راقب القطع سريعة الدوران (فلاتر، أقمشة، بواجي) وحدّث كمياتها أولاً بأول.\n"
                "3. **حركات مؤمّنة ببوابة التأكيد:** أي تعديل مخزون أو فاتورة أو مرتجع (RMA) يمر بالمراجعة الصريحة قبل الترحيل المحاسبي.\n\n"
                "هل تبحث عن شرح **جرد الفروع** أم **ربط المخزون بعروض التسعيرة**؟"
            )
        else:
            reply = (
                f"### Multi-Branch Inventory & Warehouse Operations ({ws})\n"
                "1. **Branch & Bin Visibility:** Compare live stock across branches and shelf bins before quoting RFQs.\n"
                "2. **Fast-Mover Reorder Control:** Keep high-turnover items (filters, pads, plugs) updated across storefronts.\n"
                "3. **Confirmation-Gated Posting:** Stock adjustments, invoices, and RMA entries always require explicit review.\n\n"
                "Would you like guidance on **cross-branch stock counts** or **RFQ stock reservation**?"
            )
        reasoning_ar = [
            f"وجّهتُ الاستفسار إلى مساعد المخزون والفروع في ({ws}).",
            "أوضحتُ خطوات تتبع الفروع وبوابة التأكيد لحركات المخزون.",
        ]
        reasoning_en = [
            f"Routed request to Inventory & Warehouses specialist in ({ws}).",
            "Covered cross-branch bin tracking and confirmation-gated stock updates.",
        ]

    # 8. Webhooks / custom domains / isolation
    elif signals.get("isWebhookDomain"):
        intent = "teacher_webhooks_domains_isolation"
        if is_ar:
            reply = (
                f"{opener_ar}\n\n"
                f"### دليل المعلم الذكي — الويب هوك والنطاق المخصص والعزل ({ws})\n"
                "1. **الويب هوك (Webhooks):** من **إعدادات المتجر ← الويب هوك** أضف رابط `HTTPS` عام (مع حظر `localhost` والشبكات الخاصة لحماية SSRF)، واحفظ مفتاح التوقيع **HMAC-SHA256** (`X-Platform-Signature`) ثم اختبر التسليم.\n"
                "2. **النطاق المخصص:** اربط نطاق متجرك وأضف سجلات `CNAME` / `A` و `TXT` (`_spmp-verify`) ثم اضغط **فحص DNS**؛ نطاقات `spareparts-ye.online` الأساسية محمية من فك الربط.\n"
                "3. **العزل الصارم:** مفاتيح الويب هوك والنطاقات معزولة بالكامل لمساحة متجرك (`403 Forbidden` ضد الوصول العابر) وتُسجّل في سجل التدقيق.\n\n"
                "> **ملاحظة:** هذا الشرح للقراءة فقط ولا يُعدّل أي إعداد تلقائياً."
            )
        else:
            reply = (
                f"### Teacher AI Guide — Webhooks, Custom Domains & Isolation ({ws})\n"
                "1. **Store Webhooks:** In **Store Settings → Webhooks**, add a public `HTTPS` endpoint (SSRF guards block localhost/private IPs), store the one-time **HMAC-SHA256** secret (`X-Platform-Signature`), and run **Test** / **Retry**.\n"
                "2. **Custom Domains:** Link your domain, configure `CNAME` / `A` and `_spmp-verify` `TXT` records, and click **Verify DNS**. Primary `spareparts-ye.online` hosts are protected from unlink.\n"
                "3. **Strict Workspace Isolation:** Webhook secrets and domains are isolated per store (`403 Forbidden` cross-scope) with full audit logging.\n\n"
                "> **Note:** Guidance is read-only and never auto-commits settings."
            )
        reasoning_ar = [
            "صنّفتُ السؤال كإرشاد تقني حول الويب هوك والنطاقات المخصصة وعزل المساحات.",
            "قدّمتُ الخطوات الدقيقة مع تأكيد أن المحادثة لا تعدّل الإعدادات تلقائياً.",
        ]
        reasoning_en = [
            "Classified query as technical Teacher AI guidance for webhooks, custom domains, and isolation.",
            "Provided exact setup & SSRF/HMAC safeguards in read-only mode.",
        ]

    # 9. General conversational / store onboarding / overview fallback
    else:
        intent = "store_onboarding_guide" if signals.get("isStoreOnboarding") else "teacher_platform_overview"
        if is_ar:
            reply = (
                f"{opener_ar}\n\n"
                f"أقدر أساعدك مباشرة داخل **{ws}** ({envelope['displayRoleAr']}) في أي من هذه المسارات:\n"
                "1. **تحديد قطعة غيار بدقة:** اكتب لي نوع السيارة والموديل واسم القطعة، أو أرسل **رقم الشاصي (VIN)** أو **صورة القطعة**.\n"
                "2. **مقارنة الأصلي والبديل وطلب تسعيرة (RFQ):** نساعدك تختار الأنسب لميزانيتك وتطلب عروضاً من عدة متاجر بأمان.\n"
                "3. **تشغيل متجر قطع غيار (`<slug>`):** استيراد كتالوج CSV، رفع صور وفيديو **5 MB / 15s HD**، وإدارة مخزون الفروع والمحاسبة.\n\n"
                "أخبرني: **ما نوع السيارة أو القطعة التي تعمل عليها الآن؟** أو أي خطوة تحب نبدأ بها؟"
            )
        else:
            reply = (
                f"I can help you right away on **{ws}** ({envelope['displayRoleEn']}) with:\n"
                "1. **Exact part matching:** Tell me your vehicle make/model/year and needed part, or share a **17-char VIN** / **OEM photo**.\n"
                "2. **OEM vs. Aftermarket & Multi-Store RFQs:** Compare quality tiers and collect store quotes safely.\n"
                "3. **Running a Spare Parts Store (`<slug>`):** CSV catalog imports, **5 MB / 15s HD** product media, and multi-branch ERP.\n\n"
                "What **vehicle or part** are you working on today?"
            )
        reasoning_ar = [
            f"قيّمتُ السياق الحالي ({envelope['displayRoleAr']} · {ws} · {envelope['activeScreenLabelAr']}).",
            "قدّمتُ مسارات واضحة وسؤالاً تفاعلياً لتحديد السيارة أو القطعة المطلوبة.",
        ]
        reasoning_en = [
            f"Assessed active context ({envelope['displayRoleEn']} · {ws} · {envelope['activeScreenLabelEn']}).",
            "Presented concise starting paths and asked a direct intake question.",
        ]

    followups = _build_dynamic_followups(signals, envelope, intent, accent, confirmation_gate)
    trace = _build_execution_trace(
        intent=intent,
        subagent=subagent,
        envelope=envelope,
        accent=accent,
        signals=signals,
        confirmation_gate=confirmation_gate,
        model_used="specialist-local-reasoning",
        reasoning_steps_ar=reasoning_ar,
        reasoning_steps_en=reasoning_en,
    )
    return {
        "platform": PLATFORM_ID,
        "workspace_slug": envelope["workspaceSlug"],
        "reply": reply,
        "speechFriendlyReply": _strip_md(reply),
        "accent": accent,
        "accentLabelAr": style["label_ar"],
        "accentLabelEn": style["label_en"],
        "locale": "ar-YE" if is_ar else "en-US",
        "subagent": subagent,
        "subagentLabelAr": sub_meta["labelAr"],
        "subagentLabelEn": sub_meta["labelEn"],
        "followUpChips": followups[:3],
        "suggestedActions": followups[:3],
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
    norm_accent = _normalize_accent(accent)
    norm_lang = _normalize_ui_lang(lang)
    envelope = await _resolve_context_envelope(
        request,
        active_screen=screen,
        store_slug=storeSlug,
        locale=norm_lang,
        accent=norm_accent,
        currency=currency,
    )
    followups, actions = _grounded_chips(envelope, envelope["dialect"])
    return {
        "success": True,
        "platform": PLATFORM_ID,
        "workspace_slug": envelope["workspaceSlug"],
        "contextEnvelope": envelope,
        "subagents": [_SUBAGENTS[s] for s in envelope["allowedSubagents"] if s in _SUBAGENTS],
        "followUpChips": followups[:3],
        "suggestedActions": followups[:3],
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
    raw_attachments = body.get("attachments") if isinstance(body.get("attachments"), list) else []
    message = str(body.get("message") or "").strip()[:2500]
    raw_lang_input = body.get("language") or body.get("uiLang") or body.get("locale")
    ui_lang = _normalize_ui_lang(raw_lang_input, default="ar")
    accent = _normalize_accent(body.get("accent") or body.get("voiceAccent") or body.get("dialect"), default="ye-sanaani")
    slang_hint = str(body.get("slangHint") or "").strip()[:400]
    teacher_mode = bool(body.get("teacherMode")) or body.get("subagent") == "teacher_ai"
    requested_sub = str(body.get("subagent") or "").strip() or None

    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in message)
    has_en = any("a" <= c.lower() <= "z" for c in message)
    is_greeting_msg = bool(_GREETING_RE.match(message)) and not raw_attachments
    explicit_en_ui = ui_lang == "en"

    # Honour the selected Arabic/Yemeni dialect on greetings & very short prompts (e.g., "hello" when ye-sanaani is active)
    if has_ar:
        is_ar = True
    elif is_greeting_msg and not explicit_en_ui:
        is_ar = True
    elif has_en and len(message.split()) <= 2 and not explicit_en_ui and not re.search(r"(?:vin|oem|rfq|part|brake|filter|stock|invoice|webhook|domain)", message, re.I):
        is_ar = True
    elif has_en:
        is_ar = False
    else:
        is_ar = ui_lang == "ar"

    envelope = await _resolve_context_envelope(
        request,
        active_screen=str(body.get("activeScreen") or "landing"),
        store_slug=str(body.get("storeSlug") or "") or None,
        locale="ar" if is_ar else "en",
        accent=accent,
        currency=str(body.get("currency") or "YER"),
    )

    signals = _extract_domain_signals(message, raw_history, raw_attachments)
    signals["greetingWasEnglish"] = bool(is_greeting_msg and has_en and not has_ar)
    active_sub = _classify_subagent(message, envelope, signals, "teacher_ai" if teacher_mode else requested_sub)
    sub_meta = _SUBAGENTS.get(active_sub, _SUBAGENTS["teacher_ai"])
    _, actions = _grounded_chips(envelope, accent)
    confirmation_gate = _detect_confirmation_gate(message, is_ar, envelope, signals)

    # Privacy / RBAC gate for internal store ERP mutations by visitors
    if re.search(r"(?:رحّل|ترحيل|احذف|تعديل\s+قيد|post\s+journal|delete\s+part|approve\s+journal)", message, re.I) and not envelope["canDraft"]:
        reply = (
            f"هذا الإجراء يتطلب تسجيل الدخول كمشغّل متجر داخل **{envelope['workspaceLabel']}**. كـ **زائر** يسعدني إرشادك عبر **المعلم الذكي** حول البحث برقم الشاصي، فحص التوافق، أو تسجيل متجرك."
            if is_ar
            else f"That action requires signing in as a store operator in **{envelope['workspaceLabel']}**. As a **Visitor**, I'd be happy to guide you via **Teacher AI** on VIN lookup, fitment checks, or store onboarding."
        )
        followups = _build_dynamic_followups(signals, envelope, "rbac_scope_guard", accent, None)
        trace = _build_execution_trace(
            intent="rbac_scope_guard",
            subagent="teacher_ai",
            envelope=envelope,
            accent=accent,
            signals=signals,
            confirmation_gate=None,
            model_used="specialist-local-reasoning",
            reasoning_steps_ar=[
                f"تحقّقتُ من هوية الجلسة الموثّقة ({envelope['displayRoleAr']}).",
                "رصدتُ محاولة تنفيذ قيد أو حذف داخلي يتطلب صلاحية مشغّل متجر.",
                "منعتُ التنفيذ تلقائياً وقدّمتُ بدائل إرشادية آمنة للزائر.",
            ],
            reasoning_steps_en=[
                f"Verified server session role ({envelope['displayRoleEn']}).",
                "Detected an internal ERP mutation requiring Store Operator permissions.",
                "Blocked the write action safely and offered guided read-only alternatives.",
            ],
            rbac_blocked=True,
        )
        return {
            "platform": PLATFORM_ID,
            "workspace_slug": envelope["workspaceSlug"],
            "reply": reply,
            "speechFriendlyReply": _strip_md(reply),
            "accent": accent,
            "accentLabelAr": _ACCENT_STYLES[accent]["label_ar"],
            "accentLabelEn": _ACCENT_STYLES[accent]["label_en"],
            "locale": "ar-YE" if is_ar else "en-US",
            "subagent": "teacher_ai",
            "subagentLabelAr": _SUBAGENTS["teacher_ai"]["labelAr"],
            "subagentLabelEn": _SUBAGENTS["teacher_ai"]["labelEn"],
            "followUpChips": followups[:3],
            "suggestedActions": followups[:3],
            "actionChips": actions[:3],
            "executionTrace": trace,
            "confirmationGate": None,
            "contextEnvelope": envelope,
        }

    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return _build_humanized_specialist_reply(
            message or "hello",
            is_ar,
            accent,
            envelope,
            active_sub,
            signals,
            confirmation_gate,
        )

    accent_meta = _ACCENT_STYLES[accent]
    accent_guide = f"{accent_meta['chat_hint']} {slang_hint}".strip()
    extracted_summary = {
        k: signals.get(k)
        for k in ("vehicleAr", "vehicleEn", "year", "fuelAr", "driveAr", "partAr", "vin", "oemCode", "gradeAr", "cityAr", "hasAttachment")
        if signals.get(k)
    }

    system_prompt = f"""You are a warm, practical, deeply knowledgeable **Yemeni auto-parts & workshop specialist + Teacher AI (المعلم الذكي)** for **SpareParts-YE (spareparts-ye.online)** — Multi-Store Auto & Industrial Spare Parts Marketplace + Store ERP.

=== HUMANIZED PERSONA & TONE ===
- Speak like a trusted, experienced Yemeni auto-parts advisor who genuinely cares about getting the customer or mechanic the right fit—NOT a robotic menu bot.
- Dialect guidance: {accent_guide}
- Keep technical specs (VIN, OEM codes, torque/dimensions, fitment warnings) crisp and unmistakable—never overdo slang inside technical details.
- Give concise, well-structured Markdown answers (use bullet/numbered steps, bold key specs, monospace `OEM/VIN` codes, and compact Markdown tables when comparing OEM vs. Aftermarket vs. Used).
- When key fitment details are missing, ask 2–3 natural, helpful clarifying questions (vehicle make/model/year, **17-char VIN / رقم الشاصي**, **OEM part number**, new vs. aftermarket vs. used, budget/city).
- NEVER repeat a canned greeting mid-conversation.

=== VERIFIED SERVER CONTEXT ENVELOPE ===
- Actor Type: {envelope['actorType']} ({envelope['displayRoleEn']} / {envelope['displayRoleAr']})
- Store / Workspace: {envelope['workspaceLabel']} (NEVER expose the word "tenant"; use "Store" / "Workspace" / "المتجر")
- Active Screen: {envelope['activeScreen']} ({envelope['activeScreenLabelEn']} / {envelope['activeScreenLabelAr']})
- Active Subagent: {active_sub} ({sub_meta['labelEn']} / {sub_meta['labelAr']})
- Allowed Subagents: {", ".join(envelope['allowedSubagents'])}
- Privacy Scope: {envelope['privacyScope']}
- Extracted Signals from Conversation: {json.dumps(extracted_summary, ensure_ascii=False)}
- Write Confirmation Gate Triggered: {bool(confirmation_gate)}

=== DOMAIN SAFETY & BEST PRACTICES ===
- ALWAYS include a concise fitment/compatibility caveat before checkout or RFQ drafts (verify 17-char VIN, OEM part number, and gallery photos with seller or certified mechanic).
- Support part-number/gallery verification, 5 MB / 15s HD-first product videos, and multi-branch stock comparisons.
- NEVER auto-commit financial, inventory, RFQ, webhook, or domain writes from chat/voice—always respect explicit confirmation gates.

=== OUTPUT FORMAT (STRICT JSON ONLY) ===
Return ONLY valid JSON with these exact keys:
- `reply`: rich Markdown response string
- `speechFriendlyReply`: clean spoken version without Markdown symbols (<= 900 chars)
- `intent`: short snake_case intent string
- `reasoningStepsAr`: array of 2 to 4 concise, safe Arabic reasoning summary steps (no secrets, no raw chain-of-thought)
- `reasoningStepsEn`: array of 2 to 4 concise, safe English reasoning summary steps
- `followUpChips`: array of 2 to 3 dynamic context-aware follow-up chips tailored specifically to what the user just asked, each having `labelAr`, `labelEn`, `promptAr`, `promptEn`"""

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
    for att in raw_attachments[:2]:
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
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.65, "maxOutputTokens": 1100},
        },
        ensure_ascii=False,
    ).encode("utf-8")

    dynamic_fallback_chips = _build_dynamic_followups(signals, envelope, active_sub, accent, confirmation_gate)

    for model in (PRIMARY_CHAT_MODEL, FALLBACK_CHAT_MODEL):
        try:
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}",
                data=payload_bytes,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=18) as resp:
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
                    {
                        "labelAr": str(c.get("labelAr") or c.get("labelEn") or "").strip()[:80],
                        "labelEn": str(c.get("labelEn") or c.get("labelAr") or "").strip()[:80],
                        "promptAr": str(c.get("promptAr") or c.get("labelAr") or "").strip()[:300],
                        "promptEn": str(c.get("promptEn") or c.get("labelEn") or "").strip()[:300],
                        **({"subagent": str(c["subagent"])} if c.get("subagent") in _SUBAGENTS else {}),
                    }
                    for c in (parsed.get("followUpChips") if isinstance(parsed.get("followUpChips"), list) else [])[:3]
                    if isinstance(c, dict) and (c.get("labelEn") or c.get("labelAr"))
                ]
                final_chips = chips if len(chips) >= 2 else dynamic_fallback_chips[:3]
                parsed_steps_ar = parsed.get("reasoningStepsAr") if isinstance(parsed.get("reasoningStepsAr"), list) else None
                parsed_steps_en = parsed.get("reasoningStepsEn") if isinstance(parsed.get("reasoningStepsEn"), list) else None
                intent_str = str(parsed.get("intent") or active_sub)[:64]
                trace = _build_execution_trace(
                    intent=intent_str,
                    subagent=active_sub,
                    envelope=envelope,
                    accent=accent,
                    signals=signals,
                    confirmation_gate=confirmation_gate,
                    model_used=model,
                    reasoning_steps_ar=parsed_steps_ar,
                    reasoning_steps_en=parsed_steps_en,
                )
                return {
                    "platform": PLATFORM_ID,
                    "workspace_slug": envelope["workspaceSlug"],
                    "reply": parsed["reply"].strip(),
                    "speechFriendlyReply": str(parsed.get("speechFriendlyReply") or "").strip() or _strip_md(parsed["reply"]),
                    "accent": accent,
                    "accentLabelAr": accent_meta["label_ar"],
                    "accentLabelEn": accent_meta["label_en"],
                    "locale": "ar-YE" if is_ar else "en-US",
                    "subagent": active_sub,
                    "subagentLabelAr": sub_meta["labelAr"],
                    "subagentLabelEn": sub_meta["labelEn"],
                    "followUpChips": final_chips[:3],
                    "suggestedActions": final_chips[:3],
                    "actionChips": actions[:3],
                    "executionTrace": trace,
                    "confirmationGate": confirmation_gate,
                    "contextEnvelope": envelope,
                }
        except Exception as exc:
            logger.warning("Gemini chat model %s failed (%s); trying next fallback", model, type(exc).__name__)
            continue

    return _build_humanized_specialist_reply(
        message or "hello",
        is_ar,
        accent,
        envelope,
        active_sub,
        signals,
        confirmation_gate,
    )


@router.post("/api/ai/concierge-tts")
async def spareparts_concierge_tts(request: Request):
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
    accent = _normalize_accent(body.get("accent") or body.get("voiceAccent") or body.get("dialect"), default="ye-sanaani")
    style_meta = _ACCENT_STYLES[accent]
    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in text)
    req_lang = _normalize_ui_lang(body.get("language") or body.get("uiLang"), default="ar" if has_ar else "en")
    is_ar_speech = has_ar or req_lang == "ar"
    raw_locale = str(body.get("locale") or "").strip()
    locale = raw_locale if raw_locale else ("ar-YE" if is_ar_speech else "en-US")

    gemini_error: str | None = None
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()

    # Tier 1: Gemini 2.5 Flash Preview TTS (when GEMINI_API_KEY is configured)
    if api_key:
        style_prefix = (
            str(style_meta["tts_style"])
            if is_ar_speech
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
                f"https://generativelanguage.googleapis.com/v1beta/models/{TTS_MODEL}:generateContent?key={api_key}",
                data=payload_bytes,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            parts = raw.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            inline = next(
                (p.get("inlineData") for p in parts if isinstance(p, dict) and isinstance(p.get("inlineData"), dict) and p["inlineData"].get("data")),
                None,
            )
            if inline:
                mime = str(inline.get("mimeType") or "audio/L16;codec=pcm;rate=24000")
                b64_data = str(inline["data"])
                if "pcm" in mime.lower() or "l16" in mime.lower():
                    m_rate = re.search(r"rate=(\d+)", mime)
                    rate = int(m_rate.group(1)) if m_rate else 24000
                    wav_bytes = _pcm_to_wav(base64.b64decode(b64_data), rate)
                    return {
                        "ok": True,
                        "platform": PLATFORM_ID,
                        "audioDataUrl": f"data:audio/wav;base64,{base64.b64encode(wav_bytes).decode('ascii')}",
                        "mimeType": "audio/wav",
                        "voice": voice,
                        "accent": accent,
                        "accentLabelAr": style_meta["label_ar"],
                        "accentLabelEn": style_meta["label_en"],
                        "locale": locale,
                        "provider": "gemini-tts",
                        "fallback": False,
                        "model": TTS_MODEL,
                    }
                clean_mime = mime.split(";")[0].strip() or "audio/mpeg"
                return {
                    "ok": True,
                    "platform": PLATFORM_ID,
                    "audioDataUrl": f"data:{clean_mime};base64,{b64_data}",
                    "mimeType": clean_mime,
                    "voice": voice,
                    "accent": accent,
                    "accentLabelAr": style_meta["label_ar"],
                    "accentLabelEn": style_meta["label_en"],
                    "locale": locale,
                    "provider": "gemini-tts",
                    "fallback": False,
                    "model": TTS_MODEL,
                }
            gemini_error = "gemini_tts_empty_audio"
            logger.warning("Gemini TTS (%s) returned empty inlineData; falling back to neural Arabic TTS", TTS_MODEL)
        except Exception as exc:
            gemini_error = f"gemini_tts_{type(exc).__name__}"
            logger.warning("Gemini TTS (%s) failed (%s); falling back to neural Arabic TTS", TTS_MODEL, type(exc).__name__)
    else:
        gemini_error = "gemini_api_key_not_configured"

    # Tier 2: Humanized Neural Arabic/English MP3 synthesis (ar-YE-SalehNeural / ar-YE-MaryamNeural / ar-SA-ZariyahNeural)
    edge_error: str | None = None
    try:
        b64_mp3, edge_voice = await asyncio.wait_for(
            _synthesize_edge_neural_tts(text, accent, is_ar_speech),
            timeout=15.0,
        )
        return {
            "ok": True,
            "platform": PLATFORM_ID,
            "audioDataUrl": f"data:audio/mpeg;base64,{b64_mp3}",
            "mimeType": "audio/mpeg",
            "voice": edge_voice,
            "accent": accent,
            "accentLabelAr": style_meta["label_ar"],
            "accentLabelEn": style_meta["label_en"],
            "locale": locale,
            "rate": style_meta["rate"] if is_ar_speech else 1.0,
            "pitch": style_meta["pitch"] if is_ar_speech else 1.0,
            "speechText": text,
            "provider": "edge-neural-tts",
            "fallback": True,
            "fallbackReason": gemini_error,
            "model": TTS_MODEL,
        }
    except Exception as exc:
        edge_error = f"edge_tts_{type(exc).__name__}"
        logger.warning("Neural fallback TTS failed (%s: %s); returning browser_speech_synthesis metadata", type(exc).__name__, str(exc)[:140])

    # Tier 3: Browser Web Speech Synthesis graceful fallback metadata (never silent failure)
    return JSONResponse(
        status_code=200,
        content={
            "ok": True,
            "platform": PLATFORM_ID,
            "audioDataUrl": None,
            "mimeType": None,
            "voice": voice,
            "accent": accent,
            "accentLabelAr": style_meta["label_ar"],
            "accentLabelEn": style_meta["label_en"],
            "locale": locale,
            "rate": style_meta["rate"] if is_ar_speech else 1.0,
            "pitch": style_meta["pitch"] if is_ar_speech else 1.0,
            "speechText": text,
            "provider": "browser_speech_synthesis",
            "fallback": True,
            "fallbackReason": edge_error or gemini_error,
            "model": TTS_MODEL,
        },
    )
