import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  RefreshCw,
  Send,
  SwitchCamera,
  Tag,
  Users,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type { Language } from "../types/spmp.ts";
import { getAuthToken } from "../utils/authSession.ts";
import { tr } from "../utils/formatters.ts";

export type ChatAttachmentCategory = "pdf" | "image" | "excel";

export interface ChatAttachmentItem {
  id: string;
  name: string;
  mimeType: string;
  category: ChatAttachmentCategory;
  source: "file" | "camera";
  sizeBytes: number;
  url: string;
  downloadUrl: string;
  excelPreviewRows?: string[][];
}

export interface ChatMessageRecord {
  id: string;
  clientMessageId?: string;
  roomId: string;
  storeSlug: string;
  requestRef?: string;
  channelId?: string;
  senderSide: "client" | "store" | "team";
  senderName: string;
  senderRole: string;
  body: string;
  partTag?: string;
  attachments: ChatAttachmentItem[];
  createdAt: string;
  optimistic?: boolean;
}

export interface ChatPresenceMember {
  id: string;
  name: string;
  role: string;
  side: "client" | "store" | "team";
}

export interface SpmpRichChatPanelProps {
  lang: Language;
  kind: "request" | "team";
  storeSlug: string;
  /** Deterministic target key: e.g. "ORD-GEN-2085", "RFQ-GEN-502", or channel id "warehouse-fitment" */
  targetKey: string;
  titleAr: string;
  titleEn: string;
  subtitleAr?: string;
  subtitleEn?: string;
  senderSide: "client" | "store" | "team";
  senderName: string;
  senderRole: string;
  /** Optional prefilled part SKU / OEM / Order tag */
  externalPartTag?: string;
  onClearExternalPartTag?: () => void;
  /** True when rendered inside internal StoreWorkspaceShell */
  isInternalWorkspace?: boolean;
  /** Max height class for message list container */
  messagesMaxHeightClass?: string;
  onMessagePosted?: (msg: ChatMessageRecord) => void;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatChatTimestamp(iso: string, lang: Language): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  try {
    return parsed.toLocaleString(lang === "ar" ? "ar-YE" : "en-GB", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

export const SpmpRichChatPanel: React.FC<SpmpRichChatPanelProps> = ({
  lang,
  kind,
  storeSlug,
  targetKey,
  titleAr,
  titleEn,
  subtitleAr,
  subtitleEn,
  senderSide,
  senderName,
  senderRole,
  externalPartTag,
  onClearExternalPartTag,
  isInternalWorkspace = false,
  messagesMaxHeightClass = "max-h-[420px]",
  onMessagePosted,
}) => {
  const safeSlug = storeSlug.trim().toLowerCase();
  const safeTarget = targetKey.trim().replace(/[^A-Za-z0-9._-]+/g, "-");
  const roomId = `${kind}:${safeSlug}:${safeTarget}`;

  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [onlineMembers, setOnlineMembers] = useState<ChatPresenceMember[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [filterAttachmentsOnly, setFilterAttachmentsOnly] = useState<boolean>(false);

  // Composer state
  const [draftText, setDraftText] = useState<string>("");
  const [partTag, setPartTag] = useState<string>("");
  const [showTagInput, setShowTagInput] = useState<boolean>(false);
  const [stagedAttachments, setStagedAttachments] = useState<ChatAttachmentItem[]>([]);
  const [uploadingCount, setUploadingCount] = useState<number>(0);
  const [sending, setSending] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string>("");

  // Preview modals (Image Lightbox & Inline PDF Viewer)
  const [previewAttachment, setPreviewAttachment] = useState<ChatAttachmentItem | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  // Live Camera Modal state
  const [cameraOpen, setCameraOpen] = useState<boolean>(false);
  const [cameraFacing, setCameraFacing] = useState<"environment" | "user">("environment");
  const [cameraReady, setCameraReady] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string>("");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Hidden file inputs for Picture, PDF, Excel, and Device Camera fallback
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const cameraFileFallbackRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const memberIdRef = useRef<string>(
    `mbr-${Math.random().toString(36).slice(2, 10)}`
  );

  useEffect(() => {
    if (externalPartTag) {
      setPartTag(externalPartTag);
      setShowTagInput(true);
      onClearExternalPartTag?.();
    }
  }, [externalPartTag, onClearExternalPartTag]);

  const buildHeaders = useCallback(
    (json = false): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (json) headers["Content-Type"] = "application/json";
      const token = getAuthToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      if (isInternalWorkspace || kind === "team") {
        headers["X-SPMP-Store-Workspace"] = safeSlug;
      }
      return headers;
    },
    [isInternalWorkspace, kind, safeSlug]
  );

  const mergeIncomingMessage = useCallback((incoming: ChatMessageRecord) => {
    setMessages((prev) => {
      const existingIdx = prev.findIndex(
        (m) =>
          m.id === incoming.id ||
          (incoming.clientMessageId && m.clientMessageId === incoming.clientMessageId)
      );
      if (existingIdx >= 0) {
        const clone = [...prev];
        clone[existingIdx] = { ...incoming, optimistic: false };
        return clone;
      }
      return [...prev, { ...incoming, optimistic: false }];
    });
  }, []);

  const fetchRoomHistory = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/v1/chat/rooms/${encodeURIComponent(roomId)}/messages`,
        { headers: buildHeaders(false) }
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        messages?: ChatMessageRecord[];
        onlineMembers?: ChatPresenceMember[];
      };
      if (Array.isArray(data.messages)) {
        setMessages(data.messages);
      }
      if (Array.isArray(data.onlineMembers)) {
        setOnlineMembers(data.onlineMembers);
      }
    } catch {
      // Keep existing loaded state if offline
    } finally {
      setLoading(false);
    }
  }, [roomId, buildHeaders]);

  // Initial fetch & real-time WebSocket subscription on port 3000 (/api/ws/chat)
  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;

    setLoading(true);
    setErrorBanner("");
    void fetchRoomHistory();

    const connectWs = () => {
      if (disposed) return;
      try {
        const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
        ws = new WebSocket(`${proto}//${window.location.host}/api/ws/chat`);

        ws.onopen = () => {
          if (disposed || !ws) return;
          setWsConnected(true);
          ws.send(
            JSON.stringify({
              type: "room:join",
              roomId,
              authToken: getAuthToken() || "",
              workspaceStoreSlug:
                isInternalWorkspace || kind === "team" ? safeSlug : "",
              member: {
                id: memberIdRef.current,
                name: senderName,
                role: senderRole,
                side: senderSide,
              },
            })
          );
        };

        ws.onmessage = (ev) => {
          if (disposed) return;
          try {
            const payload = JSON.parse(String(ev.data || "{}"));
            if (payload.roomId !== roomId) return;
            if (payload.type === "room:init") {
              if (Array.isArray(payload.messages)) {
                setMessages(payload.messages);
              }
              if (Array.isArray(payload.onlineMembers)) {
                setOnlineMembers(payload.onlineMembers);
              }
              setLoading(false);
            } else if (payload.type === "message:created" && payload.message) {
              mergeIncomingMessage(payload.message as ChatMessageRecord);
            } else if (
              payload.type === "presence:updated" &&
              Array.isArray(payload.onlineMembers)
            ) {
              setOnlineMembers(payload.onlineMembers);
            }
          } catch {
            // Ignore non-JSON frames
          }
        };

        ws.onerror = () => {
          // Handled silently with automatic reconnect & REST reconciliation
          setWsConnected(false);
        };

        ws.onclose = () => {
          setWsConnected(false);
          if (!disposed) {
            reconnectTimer = window.setTimeout(() => {
              void fetchRoomHistory();
              connectWs();
            }, 4000);
          }
        };
      } catch {
        setWsConnected(false);
      }
    };

    connectWs();

    return () => {
      disposed = true;
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
      }
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "room:leave", roomId }));
          }
          ws.close();
        } catch {
          // Ignore close error
        }
      }
    };
  }, [
    roomId,
    fetchRoomHistory,
    mergeIncomingMessage,
    isInternalWorkspace,
    kind,
    safeSlug,
    senderName,
    senderRole,
    senderSide,
  ]);

  // Auto-scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages.length]);

  // Upload a binary File / Blob to /api/v1/chat/upload
  const uploadSingleFile = useCallback(
    async (file: File, source: "file" | "camera") => {
      setErrorBanner("");
      setUploadingCount((c) => c + 1);
      try {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("source", source);
        const res = await fetch("/api/v1/chat/upload", {
          method: "POST",
          headers: buildHeaders(false),
          body: formData,
        });
        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as { detail?: string };
          throw new Error(
            errJson.detail ||
              tr(
                lang,
                "تعذر رفع المرفق — تأكد أن الصيغة PDF أو صورة أو Excel وأقل من 10MB.",
                "Failed to upload attachment — allowed formats: PDF, Image, Excel (max 10MB)."
              )
          );
        }
        const uploaded = (await res.json()) as ChatAttachmentItem;
        setStagedAttachments((prev) => [...prev, uploaded]);
      } catch (err) {
        setErrorBanner(
          err instanceof Error
            ? err.message
            : tr(lang, "فشل رفع الملف المرفق", "File upload failed")
        );
      } finally {
        setUploadingCount((c) => Math.max(0, c - 1));
      }
    },
    [buildHeaders, lang]
  );

  const handleFilesSelected = (
    e: React.ChangeEvent<HTMLInputElement>,
    source: "file" | "camera" = "file"
  ) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    Array.from(fileList).forEach((file) => {
      void uploadSingleFile(file, source);
    });
    e.target.value = "";
  };

  // Live WebRTC Camera Lifecycle
  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraReady(false);
  }, []);

  const startCameraStream = useCallback(
    async (facing: "environment" | "user") => {
      stopCameraStream();
      setCameraError("");
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          tr(
            lang,
            "المتصفح الحالي لا يدعم البث المباشر للكاميرا داخل الإطار — استخدم زر «التقاط من كاميرا الجهاز» أدناه.",
            "Direct camera stream is restricted in this browser frame — use 'Device Camera Capture' below."
          )
        );
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraReady(true);
      } catch {
        setCameraError(
          tr(
            lang,
            "لم يتم منح إذن الكاميرا المباشرة — يمكنك الالتقاط أو اختيار صورة مباشرة عبر زر كاميرا الجهاز أدناه.",
            "Camera permission was not granted — use 'Device Camera / Photo' below to attach directly."
          )
        );
      }
    },
    [lang, stopCameraStream]
  );

  useEffect(() => {
    if (cameraOpen) {
      void startCameraStream(cameraFacing);
    } else {
      stopCameraStream();
    }
    return () => {
      stopCameraStream();
    };
  }, [cameraOpen, cameraFacing, startCameraStream, stopCameraStream]);

  const handleCaptureCameraFrame = () => {
    const video = videoRef.current;
    if (!video || !cameraReady) return;
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, width, height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const file = new File([blob], `part-camera-${stamp}.jpg`, {
          type: "image/jpeg",
        });
        void uploadSingleFile(file, "camera");
        setCameraOpen(false);
      },
      "image/jpeg",
      0.88
    );
  };

  // Send message (optimistic update + authoritative server broadcast)
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanBody = draftText.trim();
    if ((!cleanBody && stagedAttachments.length === 0) || sending || uploadingCount > 0) {
      return;
    }

    const clientMessageId = `cmsg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const attachmentsToSend = [...stagedAttachments];
    const cleanTag = partTag.trim();

    const optimisticMsg: ChatMessageRecord = {
      id: clientMessageId,
      clientMessageId,
      roomId,
      storeSlug: safeSlug,
      requestRef: kind === "request" ? safeTarget : undefined,
      channelId: kind === "team" ? safeTarget : undefined,
      senderSide,
      senderName,
      senderRole,
      body: cleanBody,
      partTag: cleanTag || undefined,
      attachments: attachmentsToSend,
      createdAt: new Date().toISOString(),
      optimistic: true,
    };

    setMessages((prev) => [...prev, optimisticMsg]);
    setDraftText("");
    setStagedAttachments([]);
    setSending(true);
    setErrorBanner("");

    try {
      const res = await fetch(
        `/api/v1/chat/rooms/${encodeURIComponent(roomId)}/messages`,
        {
          method: "POST",
          headers: buildHeaders(true),
          body: JSON.stringify({
            clientMessageId,
            senderSide,
            senderName,
            senderRole,
            body: cleanBody,
            partTag: cleanTag || undefined,
            attachmentIds: attachmentsToSend.map((a) => a.id),
          }),
        }
      );
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(errJson.detail || "Failed to send message");
      }
      const saved = (await res.json()) as ChatMessageRecord;
      mergeIncomingMessage(saved);
      onMessagePosted?.(saved);
    } catch (err) {
      // Rollback optimistic message on server rejection
      setMessages((prev) => prev.filter((m) => m.clientMessageId !== clientMessageId));
      setDraftText(cleanBody);
      setStagedAttachments(attachmentsToSend);
      setErrorBanner(
        err instanceof Error
          ? err.message
          : tr(lang, "تعذر إرسال الرسالة، حاول مجدداً.", "Could not send message. Please retry.")
      );
    } finally {
      setSending(false);
    }
  };

  const totalAttachmentsCount = useMemo(
    () => messages.reduce((sum, m) => sum + (m.attachments?.length || 0), 0),
    [messages]
  );

  const displayedMessages = useMemo(
    () =>
      filterAttachmentsOnly
        ? messages.filter((m) => m.attachments && m.attachments.length > 0)
        : messages,
    [messages, filterAttachmentsOnly]
  );

  return (
    <div className="rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] flex flex-col overflow-hidden text-xs">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-[#1c382f] bg-slate-50/80 dark:bg-[#091713] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50 truncate">
              {tr(lang, titleAr, titleEn)}
            </h3>
            <span className="text-slate-400">·</span>
            <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
              {safeTarget}
            </span>
          </div>
          {(subtitleAr || subtitleEn) && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {tr(lang, subtitleAr || "", subtitleEn || "")}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Segmented All vs Attachments Filter */}
          <div className="inline-flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-[#214237] bg-white dark:bg-[#0d201a]">
            <button
              type="button"
              onClick={() => setFilterAttachmentsOnly(false)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                !filterAttachmentsOnly
                  ? "bg-emerald-600 text-white"
                  : "text-slate-600 dark:text-slate-300 hover:text-slate-900"
              }`}
            >
              {tr(lang, "المحادثة", "Messages")} ({messages.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterAttachmentsOnly(true)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                filterAttachmentsOnly
                  ? "bg-emerald-600 text-white"
                  : "text-slate-600 dark:text-slate-300 hover:text-slate-900"
              }`}
            >
              {tr(lang, "المرفقات", "Files")} ({totalAttachmentsCount})
            </button>
          </div>

          {/* Presence & Real-Time Connection State (Text + Icon, Zero Hue-Only Signaling) */}
          <div className="inline-flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Users className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span className="font-mono tabular-nums">{Math.max(1, onlineMembers.length)}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              {wsConnected ? (
                <>
                  <Wifi className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>{tr(lang, "متصل فورياً", "Live")}</span>
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-slate-400" />
                  <span>{tr(lang, "مزامنة HTTP", "Synced")}</span>
                </>
              )}
            </span>
            <button
              type="button"
              onClick={() => void fetchRoomHistory()}
              title={tr(lang, "تحديث الرسائل", "Refresh thread")}
              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-[#142e25] text-slate-500"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Messages Stream */}
      <div
        className={`flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/40 dark:bg-[#08130f] ${messagesMaxHeightClass}`}
      >
        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
            <span>{tr(lang, "جاري تحميل سجل المحادثة والمرفقات...", "Loading conversation & files...")}</span>
          </div>
        ) : displayedMessages.length === 0 ? (
          <div className="py-10 text-center space-y-1.5 text-slate-500 dark:text-slate-400">
            <p className="font-semibold text-slate-700 dark:text-slate-200">
              {filterAttachmentsOnly
                ? tr(lang, "لا توجد ملفات مرفقة في هذه المحادثة بعد", "No attachments shared in this thread yet")
                : tr(lang, "ابدأ المحادثة الآن", "Start the conversation")}
            </p>
            <p className="text-[11px]">
              {tr(
                lang,
                "يدعم الإرسال الفوري لملفات PDF وصور القطع وجداول Excel والتقاط الكاميرا المباشر.",
                "Supports instant PDF documents, part photos, Excel sheets, and live camera capture."
              )}
            </p>
          </div>
        ) : (
          displayedMessages.map((msg) => {
            const isOwnSide =
              kind === "team"
                ? msg.senderName === senderName
                : msg.senderSide === senderSide;

            return (
              <div
                key={msg.id}
                className={`p-3.5 rounded-xl border space-y-2.5 ${
                  isOwnSide
                    ? "bg-emerald-50/75 dark:bg-emerald-950/30 border-emerald-300/70 dark:border-emerald-800/60"
                    : "bg-white dark:bg-[#0e211b] border-slate-200 dark:border-[#1e3b31]"
                } ${msg.optimistic ? "opacity-75" : ""}`}
              >
                {/* Unboxed Clean Metadata Line */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="font-bold text-slate-900 dark:text-emerald-50">
                      {msg.senderName}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{msg.senderRole}</span>
                    {msg.partTag && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                          #{msg.partTag}
                        </span>
                      </>
                    )}
                  </div>
                  <span className="font-mono tabular-nums shrink-0">
                    {formatChatTimestamp(msg.createdAt, lang)}
                  </span>
                </div>

                {/* Body Text */}
                {msg.body && (
                  <p className="text-slate-800 dark:text-slate-100 leading-relaxed whitespace-pre-wrap break-words">
                    {msg.body}
                  </p>
                )}

                {/* Attachments Grid */}
                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                    {msg.attachments.map((att) => {
                      if (att.category === "image") {
                        const isBroken = Boolean(brokenImages[att.id]);
                        return (
                          <div
                            key={att.id}
                            className="rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0a1814] overflow-hidden"
                          >
                            {!isBroken ? (
                              <button
                                type="button"
                                onClick={() => setPreviewAttachment(att)}
                                className="block w-full text-start group relative"
                              >
                                <img
                                  src={att.url}
                                  alt={att.name}
                                  referrerPolicy="no-referrer"
                                  onError={() =>
                                    setBrokenImages((prev) => ({ ...prev, [att.id]: true }))
                                  }
                                  className="w-full h-36 object-cover bg-slate-900/10"
                                />
                              </button>
                            ) : (
                              <div className="w-full h-28 flex flex-col items-center justify-center gap-1 bg-slate-100 dark:bg-[#10241e] text-slate-500">
                                <ImageIcon className="w-6 h-6 text-emerald-600" />
                                <span className="text-[11px] truncate max-w-[90%]">{att.name}</span>
                              </div>
                            )}
                            <div className="px-2.5 py-2 flex items-center justify-between gap-2 text-[11px]">
                              <div className="min-w-0">
                                <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                                  {att.name}
                                </p>
                                <p className="text-slate-500 font-mono tabular-nums">
                                  {att.source === "camera"
                                    ? tr(lang, "التقاط كاميرا", "Camera Photo")
                                    : tr(lang, "صورة", "Image")}{" "}
                                  · {formatFileSize(att.sizeBytes)}
                                </p>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setPreviewAttachment(att)}
                                  className="p-1.5 rounded border border-slate-200 dark:border-[#214237] hover:border-emerald-500 text-slate-600 dark:text-slate-300"
                                  title={tr(lang, "تكبير الصورة", "Zoom image")}
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                                <a
                                  href={att.downloadUrl}
                                  download={att.name}
                                  className="p-1.5 rounded border border-slate-200 dark:border-[#214237] hover:border-emerald-500 text-slate-600 dark:text-slate-300"
                                  title={tr(lang, "تنزيل", "Download")}
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </a>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      if (att.category === "pdf") {
                        return (
                          <div
                            key={att.id}
                            className="p-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0a1814] flex flex-col justify-between gap-2.5"
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              <FileText className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                              <div className="min-w-0">
                                <p className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                                  {att.name}
                                </p>
                                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                                  PDF · {formatFileSize(att.sizeBytes)}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setPreviewAttachment(att)}
                                className="flex-1 py-1.5 px-2.5 rounded border border-slate-300 dark:border-[#214237] hover:border-emerald-500 font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1 whitespace-nowrap"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>{tr(lang, "معاينة PDF", "Preview PDF")}</span>
                              </button>
                              <a
                                href={att.downloadUrl}
                                download={att.name}
                                className="py-1.5 px-2.5 rounded bg-slate-900 dark:bg-emerald-600 text-white font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>{tr(lang, "تنزيل", "Download")}</span>
                              </a>
                            </div>
                          </div>
                        );
                      }

                      // Excel / CSV Spreadsheet card
                      return (
                        <div
                          key={att.id}
                          className="p-3 rounded-lg border border-slate-200 dark:border-[#214237] bg-slate-50 dark:bg-[#0a1814] space-y-2 sm:col-span-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <FileSpreadsheet className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <div className="min-w-0">
                                <p className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                                  {att.name}
                                </p>
                                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                                  Excel / CSV · {formatFileSize(att.sizeBytes)}
                                </p>
                              </div>
                            </div>
                            <a
                              href={att.downloadUrl}
                              download={att.name}
                              className="py-1.5 px-3 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>{tr(lang, "تنزيل Excel", "Download Sheet")}</span>
                            </a>
                          </div>

                          {att.excelPreviewRows && att.excelPreviewRows.length > 0 && (
                            <div className="overflow-x-auto border border-slate-200 dark:border-[#1c382f] rounded bg-white dark:bg-[#08130f]">
                              <table className="w-full text-[11px] font-mono tabular-nums">
                                <tbody>
                                  {att.excelPreviewRows.slice(0, 4).map((row, rIdx) => (
                                    <tr
                                      key={rIdx}
                                      className={
                                        rIdx === 0
                                          ? "bg-slate-100 dark:bg-[#0e221c] font-bold"
                                          : "border-t border-slate-200 dark:border-[#1c382f]"
                                      }
                                    >
                                      {row.map((cell, cIdx) => (
                                        <td key={cIdx} className="px-2 py-1 truncate max-w-36">
                                          {cell}
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Error Notice */}
      {errorBanner && (
        <div className="px-4 py-2 bg-rose-50 dark:bg-rose-950/40 border-t border-rose-200 dark:border-rose-800/50 text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner("")}
            className="text-rose-500 hover:text-rose-700"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Staged Attachments Tray */}
      {(stagedAttachments.length > 0 || uploadingCount > 0) && (
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-[#1c382f] bg-slate-50 dark:bg-[#0a1814] flex flex-wrap items-center gap-2">
          {stagedAttachments.map((att) => (
            <div
              key={att.id}
              className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-emerald-500/40 bg-white dark:bg-[#0e221c] text-[11px]"
            >
              {att.category === "pdf" ? (
                <FileText className="w-3.5 h-3.5 text-rose-500 shrink-0" />
              ) : att.category === "excel" ? (
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              ) : (
                <ImageIcon className="w-3.5 h-3.5 text-sky-500 shrink-0" />
              )}
              <span className="max-w-36 truncate font-medium">{att.name}</span>
              <span className="font-mono text-slate-400 tabular-nums">
                ({formatFileSize(att.sizeBytes)})
              </span>
              <button
                type="button"
                onClick={() =>
                  setStagedAttachments((prev) => prev.filter((x) => x.id !== att.id))
                }
                className="text-slate-400 hover:text-rose-500"
                aria-label={tr(lang, "إزالة المرفق", "Remove attachment")}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          {uploadingCount > 0 && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{tr(lang, "جاري رفع المرفق...", "Uploading file...")}</span>
            </span>
          )}
        </div>
      )}

      {/* Composer & Multi-Modal Attachment Bar */}
      <form
        onSubmit={handleSendMessage}
        className="p-3 border-t border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] space-y-2.5"
      >
        {/* Hidden File Inputs */}
        <input
          ref={imageInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          className="hidden"
          onChange={(e) => handleFilesSelected(e, "file")}
        />
        <input
          ref={pdfInputRef}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          className="hidden"
          onChange={(e) => handleFilesSelected(e, "file")}
        />
        <input
          ref={excelInputRef}
          type="file"
          accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
          multiple
          className="hidden"
          onChange={(e) => handleFilesSelected(e, "file")}
        />
        <input
          ref={cameraFileFallbackRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            handleFilesSelected(e, "camera");
            setCameraOpen(false);
          }}
        />

        {/* Attachment Action Buttons Row: Pictures | PDF | Excel | Live Camera | Part Tag */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-500 text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0"
            >
              <ImageIcon className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
              <span>{tr(lang, "صورة", "Picture")}</span>
            </button>

            <button
              type="button"
              onClick={() => pdfInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-500 text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0"
            >
              <FileText className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
              <span>PDF</span>
            </button>

            <button
              type="button"
              onClick={() => excelInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] hover:border-emerald-500 text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Excel</span>
            </button>

            <button
              type="button"
              onClick={() => setCameraOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-600/50 bg-emerald-500/10 hover:border-emerald-500 text-emerald-800 dark:text-emerald-300 font-semibold whitespace-nowrap shrink-0"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>{tr(lang, "كاميرا", "Camera")}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowTagInput((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-semibold whitespace-nowrap shrink-0 ${
                showTagInput || partTag
                  ? "border-emerald-600 text-emerald-700 dark:text-emerald-300 bg-emerald-500/10"
                  : "border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#0e221c] text-slate-600 dark:text-slate-300"
              }`}
            >
              <Tag className="w-3.5 h-3.5" />
              <span>{tr(lang, "رمز القطعة", "Part OEM")}</span>
            </button>
          </div>

          <span className="hidden sm:inline text-[11px] text-slate-400 truncate">
            <Paperclip className="w-3 h-3 inline me-1" />
            {tr(lang, "PDF · صور · Excel · كاميرا", "PDF · Photos · Excel · Camera")}
          </span>
        </div>

        {showTagInput && (
          <div className="flex items-center gap-2">
            <input
              type="text"
              dir="ltr"
              value={partTag}
              onChange={(e) => setPartTag(e.target.value)}
              placeholder={tr(
                lang,
                "رقم القطعة OEM / SKU أو رقم الشاصي (اختياري)",
                "Optional OEM / SKU / VIN reference tag"
              )}
              className="w-full sm:w-72 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] font-mono text-xs focus:outline-none focus:border-emerald-600"
            />
            {partTag && (
              <button
                type="button"
                onClick={() => setPartTag("")}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Text Input + Send Button */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder={
              kind === "request"
                ? tr(
                    lang,
                    "اكتب رسالتك أو استفسار المطابقة الفنية أو أرسل المرفقات...",
                    "Write your spare part message, VIN note, or send attachments..."
                  )
                : tr(
                    lang,
                    "اكتب رسالة لفريق المتجر أو أرفق صورة قطعة / ملف PDF / جدول Excel...",
                    "Message store team or attach part photo, PDF datasheet, or Excel list..."
                  )
            }
            className="flex-1 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-[#214237] bg-slate-50 dark:bg-[#091511] text-slate-900 dark:text-emerald-50 focus:outline-none focus:border-emerald-600"
          />
          <button
            type="submit"
            disabled={
              sending ||
              uploadingCount > 0 ||
              (!draftText.trim() && stagedAttachments.length === 0)
            }
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            {sending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>{tr(lang, "إرسال", "Send")}</span>
          </button>
        </div>
      </form>

      {/* Live Camera Capture Modal */}
      {cameraOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={tr(lang, "التقاط صورة قطعة الغيار بالكاميرا", "Capture Spare Part Photo")}
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-emerald-50">
                  {tr(
                    lang,
                    "التقاط صورة قطعة الغيار أو لوحة الرقم التسلسلي",
                    "Live Spare Part & Nameplate Camera"
                  )}
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr(
                    lang,
                    "التقط صورة مباشرة للقطعة أو رقم الشاصي VIN لإرفاقها فوراً في المحادثة.",
                    "Snap a live photo of the part, OEM stamp, or VIN plate to attach immediately."
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCameraOpen(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-[#1c382f] bg-slate-950 aspect-video flex items-center justify-center relative">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${cameraReady ? "block" : "hidden"}`}
              />
              {!cameraReady && (
                <div className="p-6 text-center text-slate-300 space-y-2 max-w-sm">
                  <Camera className="w-8 h-8 text-emerald-400 mx-auto" />
                  <p className="text-xs">
                    {cameraError ||
                      tr(lang, "جاري تهيئة عدسة الكاميرا...", "Initializing camera lens...")}
                  </p>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setCameraFacing((prev) =>
                      prev === "environment" ? "user" : "environment"
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap"
                >
                  <SwitchCamera className="w-3.5 h-3.5" />
                  <span>{tr(lang, "تبديل العدسة", "Switch Lens")}</span>
                </button>

                <button
                  type="button"
                  onClick={() => cameraFileFallbackRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-[#214237] text-slate-700 dark:text-slate-200 font-semibold whitespace-nowrap"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>{tr(lang, "كاميرا الجهاز / المعرض", "Device Camera")}</span>
                </button>
              </div>

              <button
                type="button"
                disabled={!cameraReady}
                onClick={handleCaptureCameraFrame}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-bold whitespace-nowrap"
              >
                <Camera className="w-4 h-4" />
                <span>{tr(lang, "التقاط وإرفاق", "Capture & Attach")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Lightbox & PDF Inline Preview Modal */}
      {previewAttachment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={previewAttachment.name}
            className="w-full max-w-3xl rounded-xl border border-slate-200 dark:border-[#1c382f] bg-white dark:bg-[#0b1b16] overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-4 py-3 border-b border-slate-200 dark:border-[#1c382f] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 dark:text-emerald-50 truncate">
                  {previewAttachment.name}
                </p>
                <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {formatFileSize(previewAttachment.sizeBytes)}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={previewAttachment.downloadUrl}
                  download={previewAttachment.name}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{tr(lang, "تنزيل", "Download")}</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewAttachment(null)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-4 overflow-auto flex-1 bg-slate-100 dark:bg-[#08130f] flex items-center justify-center">
              {previewAttachment.category === "image" ? (
                <img
                  src={previewAttachment.url}
                  alt={previewAttachment.name}
                  referrerPolicy="no-referrer"
                  className="max-h-[72vh] w-auto rounded-lg object-contain"
                />
              ) : (
                <iframe
                  src={previewAttachment.url}
                  title={previewAttachment.name}
                  className="w-full h-[70vh] rounded-lg border border-slate-200 dark:border-[#1c382f] bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
