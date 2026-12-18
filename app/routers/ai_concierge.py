import base64
import io
import json
import os
import re
import urllib.request
import wave
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

router = APIRouter()

_ACCENT_STYLES: dict[str, dict[str, str]] = {
    "msa": {
        "chat_hint": "Use warm, clear, modern Arabic (فصحى معاصرة ودودة) when replying in Arabic.",
        "tts_style": "Speak the following text in a warm, natural, clear Modern Standard Arabic concierge voice:",
        "greeting_ar": "أهلاً بك! أنا المساعد الذكي لسوق **SpareParts-YE** لقطع غيار السيارات في اليمن.",
    },
    "ye-sanaani": {
        "chat_hint": "Naturally weave in light, warm, business-appropriate Sana'ani Yemeni phrasing (حياك الله، أبشر، تمام، مافيش مشكلة) while keeping part-number and fitment guidance clear.",
        "tts_style": "Speak the following text naturally in a warm, friendly Yemeni Sana'ani Arabic tone (اللهجة الصنعانية الودودة):",
        "greeting_ar": "حياك الله يا غالي! أبشر، أنا معك في المساعد الذكي لسوق **SpareParts-YE** لقطع غيار السيارات.",
    },
    "ye-adeni": {
        "chat_hint": "Naturally weave in light, friendly, business-appropriate Adeni Yemeni phrasing (أهلاً بك، ولا يهمك، عال العال، حاضر) while keeping parts guidance clear.",
        "tts_style": "Speak the following text naturally in a warm, breezy, friendly Yemeni Adeni Arabic tone (اللهجة العدنية اللطيفة):",
        "greeting_ar": "أهلاً بك ولا يهمك! أنا معك في المساعد الذكي لسوق **SpareParts-YE** لقطع غيار السيارات، أمورك عال العال.",
    },
    "ye-hadhrami": {
        "chat_hint": "Naturally weave in light, warm, courteous Hadhrami Yemeni phrasing (حياك الله، على راسي، أبشر بالخير، طيب) while keeping parts guidance clear.",
        "tts_style": "Speak the following text naturally in a warm, courteous, calm Yemeni Hadhrami Arabic tone (اللهجة الحضرمية الهادئة):",
        "greeting_ar": "حياك الله وعلى راسي! أبشر بالخير، أنا المساعد الذكي لسوق **SpareParts-YE** لقطع غيار السيارات.",
    },
    "ye-taizzi": {
        "chat_hint": "Naturally weave in light, approachable, business-appropriate Ta'izzi Yemeni phrasing (أهلاً وسهلاً، تمام، من عيوني، خطوة بخطوة) while keeping parts guidance clear.",
        "tts_style": "Speak the following text naturally in a warm, clear, approachable Yemeni Ta'izzi Arabic tone (اللهجة التعزية الواضحة):",
        "greeting_ar": "أهلاً وسهلاً ومن عيوني! أنا المساعد الذكي لسوق **SpareParts-YE** لقطع غيار السيارات، نساعدك خطوة بخطوة.",
    },
}


def _strip_md(text: str) -> str:
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text or "")
    cleaned = re.sub(r"[*_`#]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()[:950]


def _pcm_to_wav(pcm: bytes, sample_rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return buf.getvalue()


def _default_followups(accent: str) -> list[dict[str, str]]:
    return [
        {
            "labelEn": "VIN & OEM part lookup",
            "labelAr": "البحث برقم الشاصي والقطعة",
            "promptEn": "How do I search by VIN/chassis number and compare OEM vs. aftermarket parts?",
            "promptAr": "كيف أبحث برقم الشاصي (VIN) وأقارن بين القطع الأصلية والتجارية؟",
        },
        {
            "labelEn": "Request multi-store RFQ",
            "labelAr": "طلب تسعيرة من المتاجر",
            "promptEn": "How do RFQ quotes, store comparisons, and RMA/core returns work on SpareParts-YE?",
            "promptAr": "كيف تعمل طلبات التسعيرة (RFQ) ومقارنة المتاجر والمرتجعات على SpareParts-YE؟",
        },
        (
            {
                "labelEn": "Ask in Yemeni Arabic",
                "labelAr": "تحدث باللهجة اليمنية",
                "promptEn": "كلّمني باللهجة اليمنية واشرح لي كيف ألاقي قطعة غيار أصلية لسيارتي عبر المنصة.",
                "promptAr": "كلّمني باللهجة اليمنية واشرح لي كيف ألاقي قطعة غيار أصلية لسيارتي عبر المنصة.",
            }
            if accent == "msa"
            else {
                "labelEn": "Register my parts store",
                "labelAr": "تسجيل متجر قطع غيار",
                "promptEn": "How can a spare parts store onboard and manage inventory & ERP on SpareParts-YE?",
                "promptAr": "كيف أسجل متجر قطع غيار وأدير المخزون والمحاسبة عبر SpareParts-YE؟",
            }
        ),
    ]


def _smart_domain_reply(user_text: str, is_ar: bool, accent: str, turn_count: int) -> dict[str, Any]:
    lower = (user_text or "").lower()
    style = _ACCENT_STYLES.get(accent, _ACCENT_STYLES["msa"])
    is_ye = accent != "msa"

    if any(k in lower for k in ("vin", "chassis", "oem", "aftermarket", "fitment", "part number", "شاصي", "أصل", "تجار", "رقم القطع", "تطابق", "تويوتا", "هيونداي")):
        reply = (
            (
                "أبشر يا غالي! للوصول للقطعة الصحيحة 100% على **SpareParts-YE**:\n\n"
                if is_ye
                else "لإيجاد قطعة الغيار المطابقة بدقة على **SpareParts-YE**:\n\n"
            )
            + "- **البحث برقم الشاصي (VIN) أو رقم القطعة (OEM):** أدخل رقم الشاصي المكوّن من 17 خانة أو رقم القطعة المحفور عليها.\n"
            + "- **مقارنة الأصلي والبديل (OEM vs. Aftermarket):** قارن التوفر والأسعار والضمان بين متاجر قطع الغيار الموثقة.\n"
            + "- **إرفاق صورة القطعة:** يمكنك رفع صورة القطعة القديمة أو كرت السيارة لتسهيل المطابقة مع البائع.\n\n"
            + "*تنبيه هام للمطابقة: هذه إرشادات عامة فقط — تحقّق دائماً من تطابق رقم الشاصي (VIN) ورقم القطعة الدقيق مع البائع أو فني ميكانيكي معتمد قبل الشراء أو التركيب.*"
            if is_ar
            else "To find the exact matching auto part on **SpareParts-YE**:\n\n"
            + "- **VIN / Chassis & OEM Lookup:** Search using your 17-character VIN or the stamped OEM part number.\n"
            + "- **OEM vs. Aftermarket Comparison:** Compare availability, warranty, and pricing across verified stores.\n"
            + "- **Photo Verification:** Attach a clear photo of the old part or part label so sellers can confirm faster.\n\n"
            + "*Fitment Safety Notice: Guidance is informational only — always verify exact VIN/chassis and part-number compatibility with the seller or a certified mechanic before purchase or installation.*"
        )
        return {"reply": reply, "speechFriendlyReply": _strip_md(reply), "followUpChips": _default_followups(accent)}

    if any(k in lower for k in ("rfq", "quote", "price", "rma", "return", "core", "تسعير", "سعر", "عرض", "مرتجع", "استبدال", "ضمان")):
        reply = (
            (
                "تمام، ولا يهمك! منظومة طلبات التسعيرة (RFQ) والمرتجعات في **SpareParts-YE** تشتغل كالتالي:\n\n"
                if is_ye
                else "توفر **SpareParts-YE** دورة متكاملة لطلبات التسعيرة والمرتجعات:\n\n"
            )
            + "- **طلب تسعيرة متعدد المتاجر (RFQ):** أرسل قائمة القطع المطلوبة مع رقم الشاصي لتصلك عروض أسعار متنافسة من عدة متاجر.\n"
            + "- **تتبع الطلبات والفواتير:** اعتماد العرض وتحويله مباشرة إلى طلب شراء وفاتورة رسمية.\n"
            + "- **إدارة المرتجعات (RMA / Core Returns):** توثيق طلبات الاستبدال أو إرجاع القطع التالفة حسب سياسة المتجر.\n\n"
            + "*ملاحظة: تأكّد من شروط الضمان وتطابق رقم الشاصي (VIN) مع المتجر قبل تأكيد الطلب.*"
            if is_ar
            else "**SpareParts-YE** streamlines multi-store quotes and returns:\n\n"
            + "- **Multi-Store RFQ:** Submit your needed parts list with VIN/model details to receive competing offers from verified stores.\n"
            + "- **Order & Invoice Tracking:** Accept the best quote and track dispatch and invoicing in one place.\n"
            + "- **RMA & Core Returns:** Structured return/exchange tracking subject to each store's policy.\n\n"
            + "*Note: Always confirm final part fitment (VIN/part number) and warranty terms directly with the seller.*"
        )
        return {"reply": reply, "speechFriendlyReply": _strip_md(reply), "followUpChips": _default_followups(accent)}

    if any(k in lower for k in ("store", "erp", "register", "vendor", "seller", "inventory", "متجر", "تاجر", "بائع", "مخزون", "تسجيل", "محاسب")):
        reply = (
            "يمكن لمتاجر وموزعي قطع الغيار الانضمام وإدارة أعمالهم بالكامل عبر **SpareParts-YE ERP**:\n\n"
            "- **تسجيل ذاتي للمتجر:** واجهة مستقلة للمتجر وكتالوج قطع مرتبط بأرقام OEM والموديلات.\n"
            "- **مخزون وفوترة ومحاسبة:** متابعة الرفوف والمستودعات، المشتريات، الخزينة، والتقارير المالية.\n"
            "- **العمل دون إنترنت (Offline IndexedDB):** مزامنة تلقائية للعمليات عند عودة الاتصال.\n\n"
            "هل ترغب في تسجيل متجر جديد أم استعراض أدوات المخزون والمحاسبة؟"
            if is_ar
            else "Auto parts dealers and distributors can run their entire business on **SpareParts-YE ERP**:\n\n"
            "- **Store Self-Registration:** Dedicated storefront, OEM/fitment catalog, and client portal.\n"
            "- **Inventory, RFQ & Accounting:** Bin/warehouse tracking, procurement, treasury, and financial statements.\n"
            "- **Offline-Resilient Mode:** IndexedDB queueing that syncs automatically when connectivity returns.\n\n"
            "Would you like to register a store or explore the ERP inventory tools?"
        )
        return {"reply": reply, "speechFriendlyReply": _strip_md(reply), "followUpChips": _default_followups(accent)}

    if turn_count > 0:
        snippet = user_text.strip()[:70]
        reply = (
            (
                f"أبشر، بخصوص **{snippet}** — أقدر أساعدك في **SpareParts-YE** عبر البحث برقم الشاصي (VIN) أو رقم القطعة، أو رفع طلب تسعيرة (RFQ) للمتاجر الموثقة.\n\n"
                "أرسل لي نوع السيارة وسنة الصنع ورقم القطعة (أو الشاصي) لأرشدك للخطوة التالية. *(يُرجى دائماً تأكيد المطابقة النهائية مع البائع أو الميكانيكي المعتمد)*."
                if is_ye
                else f"فهمت استفسارك حول **{snippet}**.\n\nيمكنني مساعدتك في **البحث برقم الشاصي/OEM**، أو **طلب تسعيرة (RFQ)** من عدة متاجر، أو **تسجيل متجر وإدارة المخزون**. ما نوع السيارة أو القطعة التي تبحث عنها؟"
            )
            if is_ar
            else f"Got it — regarding **{snippet}**, I can help you on **SpareParts-YE** with **VIN/OEM part lookup**, **multi-store RFQ quotes**, **RMA/returns**, or **store ERP onboarding**.\n\nShare your vehicle make, year, and part name/number and I'll point you to the fastest workflow. *(Always confirm final VIN/part fitment with the seller or a certified mechanic.)*"
        )
        return {"reply": reply, "speechFriendlyReply": _strip_md(reply), "followUpChips": _default_followups(accent)}

    reply = (
        f"{style['greeting_ar']}\n\n"
        "- **البحث برقم الشاصي (VIN) ورقم القطعة (OEM)** ومقارنة الأصلي بالتجاري\n"
        "- **طلبات التسعيرة (RFQ)** من عدة متاجر قطع غيار موثقة\n"
        "- **نظام ERP للمتاجر** لإدارة المخزون والمرتجعات والمحاسبة\n\n"
        "ما نوع السيارة أو القطعة التي تبحث عنها اليوم؟"
        if is_ar
        else "Hi there! I'm the **SpareParts-YE** AI Concierge for Yemen's auto spare parts marketplace & store ERP.\n\n"
        "- **VIN / OEM Part Lookup:** Compare genuine OEM and aftermarket options\n"
        "- **Multi-Store RFQ Quotes:** Get competitive offers from verified parts dealers\n"
        "- **Store ERP & RMA:** Inventory, accounting, and offline-ready store operations\n\n"
        "What vehicle or spare part can I help you find today?"
    )
    return {"reply": reply, "speechFriendlyReply": _strip_md(reply), "followUpChips": _default_followups(accent)}


@router.post("/api/ai/concierge-chat")
async def spareparts_concierge_chat(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    raw_history = body.get("history") if isinstance(body.get("history"), list) else []
    message = str(body.get("message") or "").strip()[:2500]
    ui_lang = "en" if body.get("uiLang") == "en" else "ar"
    accent = str(body.get("voiceAccent") or "msa")
    if accent not in _ACCENT_STYLES:
        accent = "msa"
    slang_hint = str(body.get("slangHint") or "").strip()[:400]

    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in message)
    has_en = any("a" <= c.lower() <= "z" for c in message)
    is_ar = True if has_ar else (False if has_en else ui_lang == "ar")

    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return _smart_domain_reply(message or "hello", is_ar, accent, len(raw_history))

    accent_guide = f"{_ACCENT_STYLES[accent]['chat_hint']} {slang_hint}".strip()
    system_prompt = f"""You are the warm, intelligent, human-like AI Concierge for **SpareParts-YE (spareparts-ye.online)** — a Multi-Store Auto Spare Parts Marketplace & Store ERP in Yemen supporting OEM & aftermarket parts lookup, VIN/chassis matching, multi-store RFQ quotes, RMA/core returns, and offline-resilient store ERP.

=== RULES ===
1. Be genuinely helpful, concise, and conversational (Gemini-style).
2. NEVER repeat a canned welcome greeting mid-conversation. Use full conversation history for follow-ups.
3. Format replies cleanly with short paragraphs, **bold** highlights, and 2–4 concise bullets (`- ...`).
4. Language & Dialect: Reply in the user's language (Arabic or English). {accent_guide}
5. Domain Safety Guardrail: NEVER guarantee exact vehicle fitment or mechanical safety. Always remind users to verify exact VIN/chassis and part-number fitment with the seller or a certified mechanic before purchase/installation.
6. Return ONLY valid JSON with keys: `reply`, `speechFriendlyReply`, `followUpChips` (2–3 items with `labelEn`, `labelAr`, `promptEn`, `promptAr`)."""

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
    for att in (body.get("attachments") if isinstance(body.get("attachments"), list) else [])[:2]:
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
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.65, "maxOutputTokens": 850},
        },
        ensure_ascii=False,
    ).encode("utf-8")

    for model in ("gemini-3.8-flash", "gemini-3.5-flash-lite"):
        try:
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}",
                data=payload_bytes,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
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
                    c
                    for c in (parsed.get("followUpChips") if isinstance(parsed.get("followUpChips"), list) else [])[:3]
                    if isinstance(c, dict) and (c.get("labelEn") or c.get("labelAr"))
                ]
                return {
                    "reply": parsed["reply"].strip(),
                    "speechFriendlyReply": str(parsed.get("speechFriendlyReply") or "").strip() or _strip_md(parsed["reply"]),
                    "followUpChips": chips if len(chips) >= 2 else _default_followups(accent),
                }
        except Exception:
            continue

    return _smart_domain_reply(message or "hello", is_ar, accent, len(raw_history))


@router.post("/api/ai/concierge-tts")
async def spareparts_concierge_tts(request: Request):
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return JSONResponse(status_code=503, content={"error": "Neural TTS not configured."})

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
    accent = str(body.get("accent") or "msa")
    if accent not in _ACCENT_STYLES:
        accent = "msa"
    has_ar = any(0x0600 <= ord(c) <= 0x06FF for c in text)
    locale = str(body.get("locale") or ("ar-YE" if (has_ar and accent != "msa") else ("ar-SA" if has_ar else "en-US")))
    style = _ACCENT_STYLES[accent]["tts_style"] if has_ar else "Speak the following text in a warm, natural, conversational English concierge voice:"

    tts_payload = json.dumps(
        {
            "contents": [{"parts": [{"text": f"{style}\n\n{text}"}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}},
            },
        },
        ensure_ascii=False,
    ).encode("utf-8")

    try:
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}",
            data=tts_payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        parts = raw.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        inline = next((p.get("inlineData") for p in parts if isinstance(p, dict) and p.get("inlineData")), None)
        if not inline or not inline.get("data"):
            return JSONResponse(status_code=502, content={"error": "Empty TTS audio."})

        mime = str(inline.get("mimeType") or "audio/L16;codec=pcm;rate=24000")
        raw_b64 = str(inline.get("data") or "")
        if "pcm" in mime.lower() or "l16" in mime.lower():
            m = re.search(r"rate=(\d+)", mime)
            rate = int(m.group(1)) if m else 24000
            wav_b64 = base64.b64encode(_pcm_to_wav(base64.b64decode(raw_b64), rate)).decode("ascii")
            return {"audioDataUrl": f"data:audio/wav;base64,{wav_b64}", "mimeType": "audio/wav", "voice": voice, "accent": accent, "locale": locale}
        clean_mime = mime.split(";")[0].strip() or "audio/mpeg"
        return {"audioDataUrl": f"data:{clean_mime};base64,{raw_b64}", "mimeType": clean_mime, "voice": voice, "accent": accent, "locale": locale}
    except Exception:
        return JSONResponse(status_code=502, content={"error": "Neural TTS temporarily unavailable."})
