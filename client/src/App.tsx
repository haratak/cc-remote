import { useEffect, useRef, useState, useCallback } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Send,
  Circle,
  TriangleAlert,
  ChevronUp,
  ChevronDown,
  RefreshCw,
  AtSign,
  Plus,
  Sparkles,
  Cpu,
  MemoryStick,
  Thermometer,
  Terminal,
  FolderTree,
} from "lucide-react";
import { FileBrowser } from "@/components/file-browser";
import { FileEditor } from "@/components/file-editor";
import { FileManager } from "@/components/file-manager";
import { WTermTerminal } from "@/components/wterm-terminal";

declare const __BUILD_VERSION__: string;
import { CommandPalette } from "@/components/command-palette";
import { NewSession } from "@/components/new-session";

type Provider = "claude" | "codex" | "gemini" | "unknown";
const FONT_SCALE_STORAGE_KEY = "cc-remote-font-scale";
const TERMINAL_RENDERER_STORAGE_KEY = "cc-remote-terminal-renderer";
const FONT_SCALE_OPTIONS = [0.9, 1, 1.1, 1.2, 1.3] as const;
type TerminalRenderer = "legacy" | "wterm";

const PROVIDER_META: Record<Provider, { label: string; shortLabel: string; className: string }> = {
  claude: {
    label: "Claude",
    shortLabel: "CLAUDE",
    className: "border-amber-500/50 text-amber-600 dark:text-amber-400",
  },
  codex: {
    label: "Codex",
    shortLabel: "CODEX",
    className: "border-cyan-500/50 text-cyan-600 dark:text-cyan-400",
  },
  gemini: {
    label: "Gemini",
    shortLabel: "GEMINI",
    className: "border-sky-500/50 text-sky-600 dark:text-sky-400",
  },
  unknown: {
    label: "Unknown",
    shortLabel: "UNKNOWN",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
};

function normalizeProvider(provider?: string): Provider {
  return provider === "claude" || provider === "codex" || provider === "gemini" ? provider : "unknown";
}

function normalizeFontScaleIndex(value: number): number {
  return Math.min(Math.max(value, 0), FONT_SCALE_OPTIONS.length - 1);
}

function getInitialFontScaleIndex(): number {
  if (typeof window === "undefined") return 1;
  const saved = Number.parseFloat(window.localStorage.getItem(FONT_SCALE_STORAGE_KEY) || "");
  const index = FONT_SCALE_OPTIONS.findIndex((option) => option === saved);
  return index >= 0 ? index : 1;
}

function getInitialTerminalRenderer(): TerminalRenderer {
  if (typeof window === "undefined") return "legacy";
  return window.localStorage.getItem(TERMINAL_RENDERER_STORAGE_KEY) === "wterm" ? "wterm" : "legacy";
}

interface SystemStats {
  cpu: { temp: number | null; usage: number };
  mem: { totalMB: number; usedMB: number; usagePercent: number };
  swap: { totalMB: number; usedMB: number };
  load: { avg1: number; avg5: number; avg15: number };
}

interface StreamData {
  target: string;
  mode: "replace" | "append";
  ansi: string;
  html: string;
  plain: string;
  provider: Provider;
  needsApproval: boolean;
  approvalOptions: number; // 2 or 3
  approvalCommand: string;
  error?: string;
}

function mergeStreamData(current: StreamData | null, incoming: StreamData): StreamData {
  if (!current) return incoming;
  if (current.target !== incoming.target) return { ...incoming, mode: "replace" };
  if (incoming.mode === "replace") return incoming;

  if (current.mode === "replace") {
    return {
      ...incoming,
      mode: "replace",
      ansi: `${current.ansi || ""}${incoming.ansi || ""}`,
      html: current.html + incoming.html,
      plain: `${current.plain || ""}${incoming.plain || ""}`,
    };
  }

  return {
    ...incoming,
    mode: "append",
    ansi: `${current.ansi || ""}${incoming.ansi || ""}`,
    html: current.html + incoming.html,
    plain: `${current.plain || ""}${incoming.plain || ""}`,
  };
}

type PaneActivity = "idle" | "active" | "waiting" | "approval";

interface TmuxPane {
  windowIndex: number;
  windowName: string;
  paneIndex: number;
  command: string;
  provider: Provider;
  active: boolean;
  target: string;
  activity: PaneActivity;
}

interface TmuxSession {
  name: string;
  windows: number;
  attached: boolean;
  active: boolean;
  activity: PaneActivity;
}

const ACTIVITY_COLORS: Record<PaneActivity, string> = {
  idle: "text-muted-foreground",
  waiting: "text-blue-400",
  active: "text-green-500",
  approval: "text-yellow-500",
};



interface StatusData {
  session: string;
  windowIndex: string;
  windowName: string;
  command: string;
  provider: Provider;
  currentTarget: string;
  resolvedTarget: string;
  needsApproval: boolean;
  approvalOptions: number;
  approvalCommand: string;
  terminalFrame?: StreamData | null;
}

type DraftUpdater = string | ((current: string) => string);

export default function App() {
  const [switchingState, setSwitchingState] = useState<{
    type: "pane" | "session" | "refresh";
    label: string;
  } | null>(null);
  const [connected, setConnected] = useState(false);
  const [terminalHtml, setTerminalHtml] = useState("");
  const [terminalFrame, setTerminalFrame] = useState<StreamData | null>(null);
  const [terminalRenderer, setTerminalRenderer] = useState<TerminalRenderer>(getInitialTerminalRenderer);
  const [terminalResetVersion, setTerminalResetVersion] = useState(0);
  const [needsApproval, setNeedsApproval] = useState(false);
  const [approvalCommand, setApprovalCommand] = useState("");
  const [approvalOptions, setApprovalOptions] = useState(3);
  const [inputDrafts, setInputDrafts] = useState<Record<string, string>>({});
  const [panes, setPanes] = useState<TmuxPane[]>([]);
  const [sessions, setSessions] = useState<TmuxSession[]>([]);
  const [status, setStatus] = useState<StatusData | null>(null);
  const [currentTarget, setCurrentTarget] = useState("");
  const [activePaneTarget, setActivePaneTarget] = useState("");
  const [currentProvider, setCurrentProvider] = useState<Provider>("unknown");
  const [streamVersion, setStreamVersion] = useState(0);
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [fontScaleIndex, setFontScaleIndex] = useState(getInitialFontScaleIndex);
  const [systemStats, setSystemStats] = useState<SystemStats | null>(null);
  const [editorFile, setEditorFile] = useState<{ path: string; cwd: string } | null>(null);
  const [viewMode, setViewMode] = useState<"terminal" | "files">("terminal");
  const terminalRef = useRef<HTMLDivElement>(null);
  const pendingStreamDataRef = useRef<StreamData | null>(null);
  const selectionFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectionHoldUntilRef = useRef(0);
  const forceNextFlushRef = useRef(false);
  const activePaneTargetRef = useRef("");
  const pauseStreamRef = useRef(false);
  const [showScrollToLatest, setShowScrollToLatest] = useState(false);
  const fontScale = FONT_SCALE_OPTIONS[fontScaleIndex];
  const draftTargetKey = activePaneTarget || currentTarget || "__global__";
  const inputText = inputDrafts[draftTargetKey] || "";
  const isWTermRenderer = terminalRenderer === "wterm";

  useEffect(() => {
    activePaneTargetRef.current = activePaneTarget;
  }, [activePaneTarget]);

  const loadPanes = useCallback(async () => {
    try {
      const res = await fetch("/windows");
      if (res.ok) {
        const data = await res.json();
        setPanes(data.panes.map((pane: TmuxPane) => ({
          ...pane,
          provider: normalizeProvider(pane.provider),
        })));
        setCurrentTarget(data.currentTarget);
      }
    } catch {}
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const res = await fetch("/sessions");
      if (res.ok) setSessions((await res.json()).sessions);
    } catch {}
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/status");
      if (res.ok) {
        const data = await res.json();
        const normalized = {
          ...data,
          provider: normalizeProvider(data.provider),
          resolvedTarget: data.resolvedTarget || data.currentTarget,
          terminalFrame: data.terminalFrame
            ? { ...data.terminalFrame, provider: normalizeProvider(data.terminalFrame.provider) }
            : null,
        };
        setStatus(normalized);
        setCurrentTarget(normalized.currentTarget);
        setActivePaneTarget(normalized.resolvedTarget);
        setCurrentProvider(normalized.provider);
        setNeedsApproval(normalized.needsApproval);
        setApprovalOptions(normalized.needsApproval ? normalized.approvalOptions || 3 : 3);
        setApprovalCommand(normalized.needsApproval ? normalized.approvalCommand || "" : "");
        if (normalized.terminalFrame) {
          setTerminalFrame(normalized.terminalFrame);
          setTerminalHtml(normalized.terminalFrame.html);
        }
        pauseStreamRef.current = false;
      }
    } catch {}
  }, []);

  const applyTerminalHtml = useCallback((data: StreamData) => {
    if (data.mode === "append") {
      setTerminalHtml((current) => current + data.html);
    } else {
      setTerminalHtml(data.html);
    }
  }, []);

  const applyApprovalState = useCallback((data: StreamData) => {
    setCurrentProvider(normalizeProvider(data.provider));
    setNeedsApproval(data.needsApproval);
    setApprovalOptions(data.needsApproval ? data.approvalOptions || 3 : 3);
    setApprovalCommand(data.needsApproval ? data.approvalCommand || "" : "");
  }, []);

  const applyStreamData = useCallback((data: StreamData) => {
    setTerminalFrame(data);
    applyTerminalHtml(data);
    applyApprovalState(data);
  }, [applyTerminalHtml, applyApprovalState]);

  const isTerminalAtLatest = useCallback(() => {
    const el = terminalRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  }, []);

  const hasTerminalSelection = useCallback(() => {
    const el = terminalRef.current;
    const selection = window.getSelection();
    if (!el || !selection || selection.isCollapsed || selection.rangeCount === 0) return false;

    for (let index = 0; index < selection.rangeCount; index += 1) {
      const range = selection.getRangeAt(index);
      if (range.intersectsNode(el)) return true;
    }
    return false;
  }, []);

  const extendTerminalSelectionHold = useCallback((durationMs: number = 1500) => {
    selectionHoldUntilRef.current = Date.now() + durationMs;
  }, []);

  const isTerminalSelectionLocked = useCallback(() => {
    return hasTerminalSelection() || Date.now() < selectionHoldUntilRef.current;
  }, [hasTerminalSelection]);

  const flushPendingStreamData = useCallback(() => {
    if (isTerminalSelectionLocked()) return;
    const pending = pendingStreamDataRef.current;
    if (!pending) return;
    pendingStreamDataRef.current = null;
    flushSync(() => applyStreamData(pending));
    const el = terminalRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [applyStreamData, isTerminalSelectionLocked]);

  const schedulePendingStreamFlush = useCallback(() => {
    if (selectionFlushTimerRef.current) clearTimeout(selectionFlushTimerRef.current);
    selectionFlushTimerRef.current = setTimeout(flushPendingStreamData, 1600);
  }, [flushPendingStreamData]);

  const setDraftForCurrentTarget = useCallback((value: DraftUpdater) => {
    setInputDrafts((current) => {
      const previous = current[draftTargetKey] || "";
      const next = typeof value === "function" ? (value as (current: string) => string)(previous) : value;
      if (!next) {
        const { [draftTargetKey]: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, [draftTargetKey]: next };
    });
  }, [draftTargetKey]);

  // SSE
  useEffect(() => {
    let es: EventSource;
    let timer: ReturnType<typeof setTimeout>;
    function connect() {
      es = new EventSource("/stream");
      es.onopen = () => setConnected(true);
      es.onmessage = (e) => {
        const data: StreamData = JSON.parse(e.data);
        if (data.error) return;
        const normalizedData = { ...data, provider: normalizeProvider(data.provider) };
        if (pauseStreamRef.current) return;
        const activeTarget = activePaneTargetRef.current;
        if (normalizedData.target && activeTarget && normalizedData.target !== activeTarget) return;
        // Approval state is always applied immediately regardless of selection
        applyApprovalState(normalizedData);
        // Only gate on text-selection (to not break copy-paste). The scroll-position
        // gate was removed because capture-pane always returns the last 200 lines of the
        // pane — there is no "old history" to protect by scrolling up, so gating on
        // isTerminalAtLatest() just caused a deadlock when content grew under the viewport.
        if (isTerminalSelectionLocked()) {
          pendingStreamDataRef.current = mergeStreamData(pendingStreamDataRef.current, normalizedData);
          schedulePendingStreamFlush();
          return;
        }
        // Clear force-flush (no longer needed for scroll gating, but consumers may still set it)
        if (forceNextFlushRef.current) forceNextFlushRef.current = false;
        pendingStreamDataRef.current = null;
        // flushSync ensures the DOM is committed before we read scrollHeight
        flushSync(() => {
          setTerminalFrame(normalizedData);
          applyTerminalHtml(normalizedData);
        });
        // Auto-scroll to bottom after the new HTML is in the DOM
        const el = terminalRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      };
      es.onerror = () => {
        setConnected(false);
        es.close();
        timer = setTimeout(connect, 3000);
      };
    }
    connect();
    // Reconnect when the tab becomes visible — mobile browsers suspend background
    // EventSource connections and may not resume them cleanly on return.
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        es?.close();
        clearTimeout(timer);
        forceNextFlushRef.current = true;
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      es?.close();
      clearTimeout(timer);
    };
  }, [applyApprovalState, applyTerminalHtml, applyStreamData, isTerminalSelectionLocked, schedulePendingStreamFlush, streamVersion]);

  useEffect(() => {
    const handleSelectionChange = () => {
      if (hasTerminalSelection()) extendTerminalSelectionHold();
      schedulePendingStreamFlush();
    };

    const handleTerminalInteraction = (event: Event) => {
      const el = terminalRef.current;
      const target = event.target;
      if (!(el && target instanceof Node && el.contains(target))) return;
      extendTerminalSelectionHold();
      schedulePendingStreamFlush();
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("copy", handleTerminalInteraction);
    document.addEventListener("contextmenu", handleTerminalInteraction);
    document.addEventListener("touchend", handleTerminalInteraction, true);
    document.addEventListener("pointerup", handleTerminalInteraction, true);
    window.addEventListener("blur", schedulePendingStreamFlush);
    window.addEventListener("focus", schedulePendingStreamFlush);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("copy", handleTerminalInteraction);
      document.removeEventListener("contextmenu", handleTerminalInteraction);
      document.removeEventListener("touchend", handleTerminalInteraction, true);
      document.removeEventListener("pointerup", handleTerminalInteraction, true);
      window.removeEventListener("blur", schedulePendingStreamFlush);
      window.removeEventListener("focus", schedulePendingStreamFlush);
      if (selectionFlushTimerRef.current) clearTimeout(selectionFlushTimerRef.current);
    };
  }, [extendTerminalSelectionHold, hasTerminalSelection, schedulePendingStreamFlush]);

  const updateScrollToLatestHint = useCallback(() => {
    const el = terminalRef.current;
    if (!el) return;
    if (isTerminalSelectionLocked()) return;
    setShowScrollToLatest(Boolean(pendingStreamDataRef.current) || !isTerminalAtLatest());
  }, [isTerminalAtLatest, isTerminalSelectionLocked]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(updateScrollToLatestHint);
    return () => window.cancelAnimationFrame(frame);
  }, [terminalHtml, currentProvider, fontScale, updateScrollToLatestHint]);

  useEffect(() => {
    document.documentElement.style.setProperty("--app-font-scale", String(fontScale));
    window.localStorage.setItem(FONT_SCALE_STORAGE_KEY, String(fontScale));
  }, [fontScale]);

  useEffect(() => {
    window.localStorage.setItem(TERMINAL_RENDERER_STORAGE_KEY, terminalRenderer);
    if (terminalRenderer === "wterm") setShowScrollToLatest(false);
  }, [terminalRenderer]);

  const handleScroll = () => {
    updateScrollToLatestHint();
    flushPendingStreamData();
  };

  const scrollToLatest = () => {
    const pending = pendingStreamDataRef.current;
    if (pending) {
      pendingStreamDataRef.current = null;
      applyStreamData(pending);
    }
    // Double rAF to ensure layout is computed after innerHTML update
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = terminalRef.current;
        if (!el) return;
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
        requestAnimationFrame(updateScrollToLatestHint);
      });
    });
  };

  // Periodic refresh
  useEffect(() => {
    loadPanes(); loadSessions(); loadStatus();
    const id = setInterval(() => { loadPanes(); loadSessions(); loadStatus(); }, 5000);
    return () => clearInterval(id);
  }, [loadPanes, loadSessions, loadStatus]);

  // System stats polling
  useEffect(() => {
    const loadStats = async () => {
      try {
        const res = await fetch("/system-stats");
        if (res.ok) setSystemStats(await res.json());
      } catch {}
    };
    loadStats();
    const id = setInterval(loadStats, 5000);
    return () => clearInterval(id);
  }, []);

  // Screen Wake Lock — keep screen on while the app is open
  useEffect(() => {
    let wakeLock: WakeLockSentinel | null = null;
    const request = async () => {
      try {
        if ("wakeLock" in navigator) {
          wakeLock = await navigator.wakeLock.request("screen");
        }
      } catch {}
    };
    request();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") request();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      wakeLock?.release();
    };
  }, []);

  const sendText = async () => {
    if (!inputText.trim()) return;
    try {
      await fetch("/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: inputText, target: activePaneTarget || currentTarget }),
      });
      setDraftForCurrentTarget("");
    } catch {}
  };

  const sendKey = async (key: string) => {
    // After sending a key (especially approval), force-flush the next SSE frame
    // so the response is rendered immediately even if the scroll gate would normally fail.
    forceNextFlushRef.current = true;
    pendingStreamDataRef.current = null;
    try {
      await fetch("/key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, target: activePaneTarget || currentTarget }),
      });
    } catch {}
  };

  // Leave any file-view (FileManager / FileEditor) and show the terminal.
  // File-view state is intentionally not preserved — reopening is cheap.
  const returnToTerminal = useCallback(() => {
    setEditorFile(null);
    setViewMode("terminal");
  }, []);

  const switchPane = async (target: string) => {
    const pane = panes.find((item) => item.target === target);
    pendingStreamDataRef.current = null;
    forceNextFlushRef.current = true;
    pauseStreamRef.current = false;
    setShowScrollToLatest(false);
    setTerminalHtml("");
    setTerminalFrame(null);
    setTerminalResetVersion((current) => current + 1);
    setNeedsApproval(false);
    setApprovalCommand("");
    setApprovalOptions(3);
    setActivePaneTarget(target);
    returnToTerminal();
    setSwitchingState({
      type: "pane",
      label: pane ? `${pane.windowIndex}:${pane.paneIndex} ${pane.command}` : target,
    });
    setCurrentTarget(target);
    setCurrentProvider(pane?.provider ?? "unknown");
    try {
      await fetch("/window", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target }) });
      await Promise.allSettled([loadPanes(), loadStatus()]);
    } catch {} finally {
      setSwitchingState((current) => (current?.type === "pane" ? null : current));
    }
  };

  const switchSession = async (name: string) => {
    pendingStreamDataRef.current = null;
    forceNextFlushRef.current = true;
    setShowScrollToLatest(false);
    pauseStreamRef.current = true;
    setTerminalHtml("");
    setTerminalFrame(null);
    setTerminalResetVersion((current) => current + 1);
    setNeedsApproval(false);
    setApprovalCommand("");
    setApprovalOptions(3);
    setActivePaneTarget("");
    returnToTerminal();
    setSwitchingState({
      type: "session",
      label: name,
    });
    setCurrentProvider("unknown");
    try {
      await fetch("/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: name }) });
      await Promise.allSettled([loadSessions(), loadPanes(), loadStatus()]);
    } catch {} finally {
      pauseStreamRef.current = false;
      setSwitchingState((current) => (current?.type === "session" ? null : current));
    }
  };

  const refreshNow = async () => {
    pendingStreamDataRef.current = null;
    forceNextFlushRef.current = true;
    pauseStreamRef.current = false;
    setShowScrollToLatest(false);
    setTerminalHtml("");
    setTerminalFrame(null);
    setTerminalResetVersion((current) => current + 1);
    setNeedsApproval(false);
    setApprovalCommand("");
    setApprovalOptions(3);
    setSwitchingState({
      type: "refresh",
      label: "手動更新",
    });
    setConnected(false);
    setStreamVersion((version) => version + 1);
    try {
      await Promise.allSettled([loadPanes(), loadSessions(), loadStatus()]);
    } finally {
      setSwitchingState((current) => (current?.type === "refresh" ? null : current));
    }
  };

  const adjustFontScale = (delta: number) => {
    setFontScaleIndex((index) => normalizeFontScaleIndex(index + delta));
  };

  const quickActions = [
    { label: "Ctrl+C", key: "C-c" },
    { label: "Enter", key: "Enter" },
    { label: "Tab", key: "Tab" },
    { label: "ESC", key: "Escape" },
    { label: "Ctrl+D", key: "C-d" },
    { label: "Ctrl+Z", key: "C-z" },
    { label: "Clear", key: "C-l" },
    { label: <ChevronUp className="h-3 w-3" />, key: "Up" },
    { label: <ChevronDown className="h-3 w-3" />, key: "Down" },
    { label: "Space", key: "Space" },
    { label: "q", key: "q" },
  ];
  const providerMeta = PROVIDER_META[currentProvider];

  return (
    <div className="flex flex-col h-dvh bg-background text-foreground">
      {/* Header */}
      <header className="flex items-center justify-between px-3 py-1.5 border-b shrink-0">
        <div className="flex items-center gap-2">
          <Circle className={`h-2.5 w-2.5 fill-current ${connected ? "text-green-500" : "text-red-500"}`} />
          <div className="flex items-center rounded-full border bg-muted/60 p-0.5">
            <Button
              size="icon"
              variant={viewMode === "terminal" && !editorFile ? "secondary" : "ghost"}
              className="h-6 w-6 rounded-full"
              onClick={returnToTerminal}
              title="ターミナル"
              aria-label="ターミナル"
            >
              <Terminal className="h-3 w-3" />
            </Button>
            <Button
              size="icon"
              variant={viewMode === "files" || editorFile ? "secondary" : "ghost"}
              className="h-6 w-6 rounded-full"
              onClick={() => { setEditorFile(null); setViewMode("files"); }}
              title="ファイル"
              aria-label="ファイル"
            >
              <FolderTree className="h-3 w-3" />
            </Button>
          </div>
          <Badge variant="outline" className={`text-[0.625rem] font-mono ${providerMeta.className}`}>
            {providerMeta.label}
          </Badge>
          <div className="flex items-center rounded-full border bg-muted/60 p-0.5">
            <Button
              size="sm"
              variant={terminalRenderer === "legacy" ? "secondary" : "ghost"}
              className="h-6 rounded-full px-2 text-[0.625rem] font-mono"
              onClick={() => setTerminalRenderer("legacy")}
            >
              HTML
            </Button>
            <Button
              size="sm"
              variant={terminalRenderer === "wterm" ? "secondary" : "ghost"}
              className="h-6 rounded-full px-2 text-[0.625rem] font-mono"
              onClick={() => setTerminalRenderer("wterm")}
            >
              WTERM
            </Button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-full border bg-muted/60 p-0.5">
            <Button
              size="icon"
              variant="ghost"
              className="h-6 w-6 rounded-full"
              onClick={() => adjustFontScale(-1)}
              title="文字サイズを小さく"
              aria-label="文字サイズを小さく"
              disabled={fontScaleIndex === 0}
            >
              <span className="text-[0.625rem] font-semibold">A-</span>
            </Button>
            <button
              type="button"
              className="min-w-11 px-1.5 text-center text-[0.625rem] font-mono text-muted-foreground"
              onClick={() => setFontScaleIndex(1)}
              title="標準サイズに戻す"
            >
              {Math.round(fontScale * 100)}%
            </button>
            <Button
              size="icon"
              variant="ghost"
              className="h-6 w-6 rounded-full"
              onClick={() => adjustFontScale(1)}
              title="文字サイズを大きく"
              aria-label="文字サイズを大きく"
              disabled={fontScaleIndex === FONT_SCALE_OPTIONS.length - 1}
            >
              <span className="text-[0.625rem] font-semibold">A+</span>
            </Button>
          </div>
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 shrink-0"
            onClick={refreshNow}
            title="Refresh"
            aria-label="Refresh"
            disabled={Boolean(switchingState)}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${switchingState ? "animate-spin" : ""}`} />
          </Button>
          {switchingState && (
            <span className="flex items-center gap-1 text-[0.625rem] text-muted-foreground font-mono">
              <RefreshCw className="h-3 w-3 animate-spin" />
              {switchingState.type === "pane" ? "PANE" : switchingState.type === "session" ? "SESSION" : "REFRESH"} {switchingState.label}
            </span>
          )}
          {status && (
            <span className="text-[0.625rem] text-muted-foreground font-mono">
              {status.session}:{status.windowIndex} {status.command}
            </span>
          )}
          <span className="text-[0.5625rem] text-muted-foreground/50 font-mono">
            {__BUILD_VERSION__}
          </span>
        </div>
      </header>

      {/* System Monitor */}
      {systemStats && (
        <div className="flex items-center gap-3 px-3 py-0.5 border-b shrink-0 text-[0.5625rem] font-mono text-muted-foreground bg-muted/30">
          {systemStats.cpu.temp !== null && (
            <span className={`flex items-center gap-1 ${systemStats.cpu.temp >= 80 ? "text-red-500" : systemStats.cpu.temp >= 65 ? "text-yellow-500" : ""}`}>
              <Thermometer className="h-3 w-3" />
              {systemStats.cpu.temp}°C
            </span>
          )}
          <span className={`flex items-center gap-1 ${systemStats.cpu.usage >= 90 ? "text-red-500" : systemStats.cpu.usage >= 70 ? "text-yellow-500" : ""}`}>
            <Cpu className="h-3 w-3" />
            {systemStats.cpu.usage}%
          </span>
          <span className={`flex items-center gap-1 ${systemStats.mem.usagePercent >= 90 ? "text-red-500" : systemStats.mem.usagePercent >= 75 ? "text-yellow-500" : ""}`}>
            <MemoryStick className="h-3 w-3" />
            {systemStats.mem.usedMB.toLocaleString()}/{systemStats.mem.totalMB.toLocaleString()}MB ({systemStats.mem.usagePercent}%)
          </span>
          <span className="opacity-60">
            Load {systemStats.load.avg1} {systemStats.load.avg5} {systemStats.load.avg15}
          </span>
        </div>
      )}

      {/* Terminal area (kept mounted even when switched to Files view to preserve SSE/scroll state) */}
      <div className={viewMode === "terminal" && !editorFile ? "flex flex-col flex-1 min-h-0" : "hidden"}>
      {/* Terminal */}
      <div className="relative flex-1 min-h-0">
        {isWTermRenderer ? (
          <div ref={terminalRef} className="h-full overflow-hidden">
            <WTermTerminal
              key={`${activePaneTarget || currentTarget || "none"}:${terminalResetVersion}`}
              frame={terminalFrame}
            />
          </div>
        ) : (
          <div
            ref={terminalRef}
            onScroll={handleScroll}
            className="h-full overflow-y-auto overflow-anchor-none p-2 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap break-all [overflow-anchor:none]"
            dangerouslySetInnerHTML={{ __html: terminalHtml }}
          />
        )}
        {isWTermRenderer && (
          <div className="pointer-events-none absolute left-3 top-3 z-10">
            <div className="inline-flex items-center rounded-full border bg-background/90 px-2 py-1 text-[0.625rem] font-mono text-muted-foreground backdrop-blur-sm">
              WTERM PREVIEW
            </div>
          </div>
        )}
        {switchingState && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center p-2">
            <div className="inline-flex items-center gap-2 rounded-md border bg-background/95 px-3 py-1.5 text-xs font-mono text-muted-foreground shadow-sm backdrop-blur-sm">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              {switchingState.type === "pane" ? "ペイン切り替え中" : switchingState.type === "session" ? "セッション切り替え中" : "更新中"}
            </div>
          </div>
        )}
        {!isWTermRenderer && showScrollToLatest && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="absolute right-3 bottom-3 h-8 rounded-full px-3 text-xs shadow-lg"
            onClick={scrollToLatest}
          >
            <ChevronDown className="h-3.5 w-3.5" />
            最新へ
          </Button>
        )}
      </div>

      {/* Approval */}
      {needsApproval && (
        <Card className="mx-3 mb-2 border-yellow-500/50 bg-yellow-500/5 py-0">
          <div className="p-3">
            <div className="flex items-center gap-2 text-yellow-500 text-sm font-medium mb-2">
              <TriangleAlert className="h-4 w-4" />
              承認が必要
              <Badge variant="outline" className={`text-[0.625rem] font-mono ${providerMeta.className}`}>
                {providerMeta.label}
              </Badge>
            </div>
            {approvalCommand && (
              <div className="bg-muted rounded px-3 py-2 text-xs font-mono mb-3 border-l-2 border-muted-foreground/30">
                {approvalCommand}
              </div>
            )}
            <div className="flex gap-2">
              {approvalOptions === 3 ? (
                <>
                  <Button variant="outline" size="sm" className="flex-1 border-red-500/50 text-red-500 hover:bg-red-500/10 h-8 text-xs" onClick={() => sendKey("3")}>
                    拒否
                  </Button>
                  <Button variant="outline" size="sm" className="flex-1 border-green-500/50 text-green-500 hover:bg-green-500/10 h-8 text-xs" onClick={() => sendKey("2")}>
                    全て許可
                  </Button>
                  <Button size="sm" className="flex-1 bg-green-600 hover:bg-green-700 text-white h-8 text-xs" onClick={() => sendKey("1")}>
                    許可
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="outline" size="sm" className="flex-1 border-red-500/50 text-red-500 hover:bg-red-500/10 h-8 text-xs" onClick={() => sendKey("2")}>
                    拒否
                  </Button>
                  <Button size="sm" className="flex-1 bg-green-600 hover:bg-green-700 text-white h-8 text-xs" onClick={() => sendKey("1")}>
                    許可
                  </Button>
                </>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* Quick Actions */}
      <div className="flex gap-1 px-3 py-1 overflow-x-auto border-t shrink-0 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
        {quickActions.map((action) => (
          <Button key={action.key} variant="secondary" size="sm" className="shrink-0 text-[0.625rem] h-6 px-2 rounded-full" onClick={() => sendKey(action.key)}>
            {action.label}
          </Button>
        ))}
      </div>

      {/* Input */}
      <div className="flex gap-2 px-3 py-2 border-t shrink-0">
        <Button size="sm" variant="ghost" className="shrink-0 h-10 px-3 gap-1.5" onClick={() => setCommandPaletteOpen(true)}>
          <Sparkles className="h-4 w-4" />
          <span className="text-xs font-medium">Skills</span>
        </Button>
        <Button size="icon" variant="ghost" className="shrink-0 h-10 w-10" onClick={() => setFileBrowserOpen(true)}>
          <AtSign className="h-4 w-4" />
        </Button>
        <Textarea
          lang="ja"
          value={inputText}
          onChange={(e) => setDraftForCurrentTarget(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              sendText();
            }
          }}
          enterKeyHint="send"
          placeholder={currentProvider === "unknown" ? "指示を入力..." : `${providerMeta.label} へ指示を入力...`}
          className="flex-1 min-h-[2.5rem] max-h-[7.5rem] resize-none font-mono text-sm"
          rows={1}
        />
        <Button size="icon" className="shrink-0 h-10 w-10" onClick={sendText}>
          <Send className="h-4 w-4" />
        </Button>
      </div>
      </div>

      {/* File Manager (mounted only when active to avoid background fetches) */}
      {viewMode === "files" && !editorFile && (
        <div className="flex-1 min-h-0">
          <FileManager onOpenEditor={(path, cwd) => setEditorFile({ path, cwd })} />
        </div>
      )}

      {/* File Editor (full-screen, replaces main area) */}
      {editorFile && (
        <div className="flex-1 min-h-0">
          <FileEditor
            file={editorFile}
            onClose={() => setEditorFile(null)}
            onInsertToInput={(text) =>
              setDraftForCurrentTarget((prev) => {
                if (!prev) return text;
                return prev.endsWith("\n") || prev.endsWith(" ") ? prev + text : prev + "\n" + text;
              })
            }
          />
        </div>
      )}

      {/* File Browser */}
      <FileBrowser
        open={fileBrowserOpen}
        onClose={() => setFileBrowserOpen(false)}
        onSelect={(path) => setDraftForCurrentTarget((prev) => prev + "@" + path + " ")}
        onEdit={(path, cwd) => setEditorFile({ path, cwd })}
      />

      {/* Command Palette */}
      <CommandPalette
        open={commandPaletteOpen}
        provider={currentProvider}
        onClose={() => setCommandPaletteOpen(false)}
        onSelect={(cmd) => setDraftForCurrentTarget((prev) => prev + cmd + " ")}
      />

      {/* Pane Tabs */}
      {panes.length > 0 && (
        <div className="flex gap-1 px-3 py-1.5 overflow-x-auto border-t shrink-0 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
          {panes.map((p) => (
            <Badge
              key={p.target}
              variant={p.target === currentTarget || (p.active && !currentTarget.includes('.')) ? "default" : "outline"}
              className={`cursor-pointer shrink-0 font-mono text-[0.6875rem] ${switchingState ? "opacity-70" : ""}`}
              onClick={() => {
                if (!switchingState) void switchPane(p.target);
              }}
            >
              {switchingState?.type === "pane" && switchingState.label === `${p.windowIndex}:${p.paneIndex} ${p.command}` ? (
                <RefreshCw className="mr-1 h-3 w-3 animate-spin" />
              ) : (
                <Circle className={`h-1.5 w-1.5 fill-current ${ACTIVITY_COLORS[p.activity]} ${p.activity === "active" ? "animate-pulse" : ""}`}  />
              )}
              {p.windowIndex}:{p.paneIndex} {p.command} · {PROVIDER_META[p.provider].shortLabel}
            </Badge>
          ))}
        </div>
      )}

      {/* Session Tabs */}
      <div className="flex gap-1 px-3 py-1.5 overflow-x-auto border-t shrink-0 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
        {sessions.map((s) => (
          <Badge
            key={s.name}
            variant={s.active ? "default" : "outline"}
            className={`cursor-pointer shrink-0 font-mono text-[0.6875rem] gap-1.5 ${switchingState ? "opacity-70" : ""}`}
            onClick={() => {
              if (!switchingState) void switchSession(s.name);
            }}
          >
            {switchingState?.type === "session" && switchingState.label === s.name ? (
              <RefreshCw className="h-3 w-3 animate-spin" />
            ) : (
              <Circle className={`h-1.5 w-1.5 fill-current ${ACTIVITY_COLORS[s.activity || "idle"]} ${s.activity === "active" ? "animate-pulse" : ""}`}  />
            )}
            {s.name}
          </Badge>
        ))}
        <Badge
          variant="outline"
          className={`cursor-pointer shrink-0 text-[0.6875rem] text-muted-foreground ${switchingState ? "pointer-events-none opacity-50" : ""}`}
          onClick={() => {
            if (!switchingState) setNewSessionOpen(true);
          }}
        >
          <Plus className="h-3 w-3" />
        </Badge>
      </div>

      {/* New Session Dialog */}
      <NewSession
        open={newSessionOpen}
        onClose={() => setNewSessionOpen(false)}
        onCreated={() => { loadSessions(); loadPanes(); loadStatus(); }}
      />
    </div>
  );
}
