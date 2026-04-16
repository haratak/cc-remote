import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Save, X, Loader2, Eye, Pencil, Quote, AtSign } from "lucide-react";
import { marked } from "marked";
import DOMPurify from "dompurify";

interface FileEditorProps {
  file: { path: string; cwd: string } | null;
  onClose: () => void;
  onInsertToInput: (text: string) => void;
}

marked.setOptions({ gfm: true, breaks: true });

function isMarkdownPath(p: string) {
  const lower = p.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".mdx");
}

export function FileEditor({ file, onClose, onInsertToInput }: FileEditorProps) {
  const [content, setContent] = useState("");
  const [originalContent, setOriginalContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [mdMode, setMdMode] = useState<"preview" | "edit">("preview");
  const [selectedText, setSelectedText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const selectionDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isDirty = content !== originalContent;
  const fullPath = file ? `${file.cwd}/${file.path}` : "";
  const isMarkdown = file ? isMarkdownPath(file.path) : false;

  const renderedHtml = useMemo(() => {
    if (!isMarkdown) return "";
    try {
      const raw = marked.parse(content, { async: false }) as string;
      return DOMPurify.sanitize(raw);
    } catch {
      return "";
    }
  }, [content, isMarkdown]);

  const loadFile = useCallback(async () => {
    if (!file) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/files/read?path=${encodeURIComponent(fullPath)}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to load file");
        return;
      }
      setContent(data.content);
      setOriginalContent(data.content);
    } catch {
      setError("Failed to load file");
    } finally {
      setLoading(false);
    }
  }, [file, fullPath]);

  useEffect(() => {
    if (file) {
      setMdMode(isMarkdownPath(file.path) ? "preview" : "edit");
      setSelectedText("");
      loadFile();
    } else {
      setContent("");
      setOriginalContent("");
      setError("");
      setSelectedText("");
    }
  }, [file, loadFile]);

  // Clear any selection when switching md mode so the floating button doesn't linger
  useEffect(() => {
    setSelectedText("");
  }, [mdMode]);

  // Track selection inside preview / textarea.
  // The button is never updated during an active drag — it waits until the
  // selection has been stable for ~500ms so the mobile selection handles can
  // be moved freely without the quote button flickering or overlapping them.
  useEffect(() => {
    if (!file) return;
    const commit = () => {
      const previewEl = previewRef.current;
      const taEl = textareaRef.current;
      const sel = window.getSelection();

      if (taEl && document.activeElement === taEl) {
        const text = taEl.value.substring(taEl.selectionStart, taEl.selectionEnd);
        setSelectedText(text.trim() ? text : "");
        return;
      }

      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectedText("");
        return;
      }
      if (previewEl) {
        const range = sel.getRangeAt(0);
        if (range.intersectsNode(previewEl)) {
          const text = sel.toString();
          setSelectedText(text.trim() ? text : "");
          return;
        }
      }
      setSelectedText("");
    };
    const handler = () => {
      if (selectionDebounceRef.current) clearTimeout(selectionDebounceRef.current);
      // Clear immediately when selection becomes empty — otherwise debounce.
      const sel = window.getSelection();
      const taEl = textareaRef.current;
      const taEmpty = taEl && document.activeElement === taEl && taEl.selectionStart === taEl.selectionEnd;
      if ((!sel || sel.isCollapsed) && !(taEl && document.activeElement === taEl)) {
        setSelectedText("");
        return;
      }
      if (taEmpty) {
        setSelectedText("");
        return;
      }
      selectionDebounceRef.current = setTimeout(commit, 500);
    };
    document.addEventListener("selectionchange", handler);
    return () => {
      document.removeEventListener("selectionchange", handler);
      if (selectionDebounceRef.current) clearTimeout(selectionDebounceRef.current);
    };
  }, [file]);

  const saveFile = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/files/write", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: fullPath, content }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to save");
        return;
      }
      setOriginalContent(content);
    } catch {
      setError("Failed to save");
    } finally {
      setSaving(false);
    }
  };

  const quoteSelection = () => {
    if (!file || !selectedText) return;
    const fence = "```";
    const trimmed = selectedText.replace(/\n+$/, "");
    const block = `\`${file.path}\`:\n${fence}\n${trimmed}\n${fence}\n`;
    onInsertToInput(block);
    onClose();
  };

  const insertMention = () => {
    if (!file) return;
    onInsertToInput(`@${file.path} `);
    onClose();
  };

  if (!file) return null;

  return (
    <div className="flex flex-col h-full bg-background relative">
      {/* Header */}
      <div className="flex items-center gap-1 px-2 py-1.5 border-b shrink-0">
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0"
          onClick={onClose}
          title="閉じる"
          aria-label="閉じる"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
        <div className="text-[0.6875rem] font-mono text-muted-foreground truncate flex-1 min-w-0">
          {file.path}
          {isDirty && <span className="text-yellow-500 ml-1">*</span>}
        </div>
        {isMarkdown && (
          <div className="flex items-center rounded-full border bg-muted/60 p-0.5 shrink-0">
            <Button
              size="icon"
              variant={mdMode === "preview" ? "secondary" : "ghost"}
              className="h-6 w-6 rounded-full"
              onClick={() => setMdMode("preview")}
              title="プレビュー"
              aria-label="プレビュー"
            >
              <Eye className="h-3 w-3" />
            </Button>
            <Button
              size="icon"
              variant={mdMode === "edit" ? "secondary" : "ghost"}
              className="h-6 w-6 rounded-full"
              onClick={() => setMdMode("edit")}
              title="編集"
              aria-label="編集"
            >
              <Pencil className="h-3 w-3" />
            </Button>
          </div>
        )}
        {selectedText && (
          <Button
            size="sm"
            variant="default"
            className="h-7 px-2 text-xs shrink-0 gap-1"
            onMouseDown={(e) => e.preventDefault()}
            onClick={quoteSelection}
            title="選択範囲を引用"
          >
            <Quote className="h-3 w-3" />
            <span>引用</span>
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0"
          onClick={insertMention}
          title="@ でターミナルに引用"
          aria-label="ファイルを @ で引用"
        >
          <AtSign className="h-3.5 w-3.5" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs shrink-0"
          onClick={saveFile}
          disabled={!isDirty || saving}
          title="保存"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          <span className="ml-1">保存</span>
        </Button>
      </div>

      {error && (
        <div className="px-3 py-1.5 text-[0.6875rem] text-red-500 bg-red-500/10 border-b shrink-0 font-mono">
          {error}
        </div>
      )}

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center h-full">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : isMarkdown && mdMode === "preview" ? (
          <div
            ref={previewRef}
            className="markdown-body h-full overflow-y-auto px-4 py-3 text-sm"
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
        ) : (
          <textarea
            ref={textareaRef}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onSelect={() => {
              const el = textareaRef.current;
              if (!el) return;
              const text = el.value.substring(el.selectionStart, el.selectionEnd);
              setSelectedText(text.trim() ? text : "");
            }}
            spellCheck={false}
            className="w-full h-full resize-none bg-background font-mono text-xs leading-relaxed p-3 outline-none"
            style={{ tabSize: 2 }}
          />
        )}
      </div>

    </div>
  );
}
