import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Folder,
  FileText,
  ChevronLeft,
  Search,
  RefreshCw,
  FilePlus,
  FolderPlus,
  Trash2,
  Pencil,
  X,
  Eye,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";

interface FileEntry {
  name: string;
  isDir: boolean;
  path: string;
  size?: number;
  mtime?: number;
}

interface FileManagerProps {
  onOpenEditor: (path: string, cwd: string) => void;
}

function formatSize(bytes?: number) {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}GB`;
}

function formatTime(ms?: number) {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toTimeString().slice(0, 5);
  const sameYear = d.getFullYear() === now.getFullYear();
  if (sameYear) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function FileManager({ onOpenEditor }: FileManagerProps) {
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [searchResults, setSearchResults] = useState<FileEntry[]>([]);
  const [dir, setDir] = useState("");
  const [cwd, setCwd] = useState("");
  const [query, setQuery] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState<null | {
    title: string;
    defaultValue?: string;
    placeholder?: string;
    onOk: (value: string) => void;
  }>(null);
  const [promptValue, setPromptValue] = useState("");
  const [confirmDialog, setConfirmDialog] = useState<null | {
    title: string;
    message: string;
    onConfirm: () => void;
  }>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const isSearching = query.length > 0;

  const loadFiles = useCallback(async (targetDir: string) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (targetDir) params.set("dir", targetDir);
      params.set("meta", "1");
      if (showHidden) params.set("hidden", "1");
      const res = await fetch(`/files?${params}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load");
      setFiles(data.files);
      setDir(data.dir);
      setCwd(data.cwd);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [showHidden]);

  const searchFiles = useCallback(async (q: string) => {
    if (!q.trim()) { setSearchResults([]); return; }
    try {
      const res = await fetch(`/files/search?q=${encodeURIComponent(q)}`);
      if (res.ok) {
        const data = await res.json();
        setSearchResults(data.files);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadFiles(dir);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHidden]);

  useEffect(() => {
    loadFiles("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    clearTimeout(searchTimer.current);
    if (query.trim()) {
      searchTimer.current = setTimeout(() => searchFiles(query), 200);
    } else {
      setSearchResults([]);
    }
    return () => clearTimeout(searchTimer.current);
  }, [query, searchFiles]);

  const handleEntryClick = (entry: FileEntry) => {
    if (entry.isDir) {
      setQuery("");
      setSearchResults([]);
      loadFiles(entry.path);
    } else {
      onOpenEditor(entry.path, cwd);
    }
  };

  const goUp = () => {
    if (dir === "." || dir === "") return;
    const parent = dir.split("/").slice(0, -1).join("/");
    loadFiles(parent);
  };

  const refresh = () => {
    setQuery("");
    setSearchResults([]);
    loadFiles(dir === "." ? "" : dir);
  };

  const fullPathFor = (entry: FileEntry) => {
    // entry.path is always relative to cwd
    return cwd + "/" + entry.path;
  };

  const currentDirAbs = dir && dir !== "." ? cwd + "/" + dir : cwd;

  const hasSelectionInside = (node: Node) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;

    for (let index = 0; index < selection.rangeCount; index += 1) {
      if (selection.getRangeAt(index).intersectsNode(node)) return true;
    }
    return false;
  };

  const handleNewFile = () => {
    setPromptValue("");
    setPrompt({
      title: "新規ファイル",
      placeholder: "filename.txt",
      onOk: async (name) => {
        if (!name.trim()) return;
        try {
          const targetPath = currentDirAbs + "/" + name.trim();
          const res = await fetch("/files/write", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: targetPath, content: "" }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error);
          refresh();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  const handleMkdir = () => {
    setPromptValue("");
    setPrompt({
      title: "新規ディレクトリ",
      placeholder: "dirname",
      onOk: async (name) => {
        if (!name.trim()) return;
        try {
          const targetPath = currentDirAbs + "/" + name.trim();
          const res = await fetch("/files/mkdir", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: targetPath }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error);
          refresh();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  const handleRename = (entry: FileEntry) => {
    setPromptValue(entry.name);
    setPrompt({
      title: "リネーム",
      defaultValue: entry.name,
      onOk: async (newName) => {
        if (!newName.trim() || newName === entry.name) return;
        try {
          const fromPath = fullPathFor(entry);
          const toPath = currentDirAbs + "/" + newName.trim();
          const res = await fetch("/files/rename", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: fromPath, to: toPath }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error);
          refresh();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  const handleDelete = (entry: FileEntry) => {
    setConfirmDialog({
      title: entry.isDir ? "ディレクトリを削除" : "ファイルを削除",
      message: `${entry.name} を削除します${entry.isDir ? "（配下ごと）" : ""}。よろしいですか？`,
      onConfirm: async () => {
        try {
          const res = await fetch("/files/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: fullPathFor(entry), recursive: entry.isDir }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error);
          refresh();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  const displayFiles = isSearching ? searchResults : files;

  return (
    <div className="flex flex-col h-full bg-background">
      {/* Path bar */}
      <div className="flex items-center gap-1 px-2 py-1.5 border-b shrink-0 overflow-x-auto">
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0"
          onClick={goUp}
          disabled={!dir || dir === "."}
          title="親ディレクトリ"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="text-[0.6875rem] font-mono text-muted-foreground truncate flex-1">
          {currentDirAbs}
        </div>
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0"
          onClick={() => setShowHidden((v) => !v)}
          title={showHidden ? "隠しファイルを非表示" : "隠しファイルを表示"}
        >
          <Eye className={`h-3.5 w-3.5 ${showHidden ? "" : "opacity-50"}`} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0"
          onClick={refresh}
          disabled={loading}
          title="再読み込み"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </Button>
      </div>

      {/* Action bar */}
      <div className="flex items-center gap-1 px-2 py-1.5 border-b shrink-0">
        <div className="flex items-center gap-1.5 bg-muted rounded-md px-2 py-1 flex-1">
          <Search className="h-3 w-3 text-muted-foreground shrink-0" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="検索..."
            className="bg-transparent text-xs font-mono w-full outline-none placeholder:text-muted-foreground/70"
          />
          {query && (
            <button onClick={() => setQuery("")} className="shrink-0 text-muted-foreground hover:text-foreground">
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0" onClick={handleNewFile} title="新規ファイル">
          <FilePlus className="h-3.5 w-3.5" />
        </Button>
        <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0" onClick={handleMkdir} title="新規ディレクトリ">
          <FolderPlus className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Error */}
      {error && (
        <div className="px-3 py-1.5 text-[0.6875rem] text-red-500 bg-red-500/10 border-b shrink-0 font-mono">
          {error}
        </div>
      )}

      {/* File list */}
      <div className="flex-1 overflow-y-auto">
        {displayFiles.length === 0 && !loading && (
          <div className="px-4 py-8 text-center text-xs text-muted-foreground">
            {isSearching ? "見つかりません" : "(空)"}
          </div>
        )}
        {displayFiles.map((entry) => (
          <div
            key={entry.path}
            className="flex items-center w-full px-2 py-2 hover:bg-accent group border-b border-border/30"
          >
            <div
              role="button"
              tabIndex={0}
              onClick={(event) => {
                if (hasSelectionInside(event.currentTarget)) return;
                handleEntryClick(entry);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                handleEntryClick(entry);
              }}
              className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {entry.isDir ? (
                <Folder className="h-4 w-4 text-blue-400 shrink-0" />
              ) : (
                <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
              )}
              <span className="truncate select-text font-mono text-xs flex-1">
                {isSearching ? entry.path : entry.name}
              </span>
              {!entry.isDir && entry.size !== undefined && (
                <span className="select-text text-[0.625rem] text-muted-foreground font-mono shrink-0 ml-1">
                  {formatSize(entry.size)}
                </span>
              )}
              {entry.mtime !== undefined && (
                <span className="select-text text-[0.625rem] text-muted-foreground/70 font-mono shrink-0 ml-1 w-10 text-right">
                  {formatTime(entry.mtime)}
                </span>
              )}
            </div>
            {!isSearching && (
              <div className="flex items-center shrink-0 ml-1">
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7"
                  onClick={(e) => { e.stopPropagation(); handleRename(entry); }}
                  title="リネーム"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 text-red-500 hover:text-red-600"
                  onClick={(e) => { e.stopPropagation(); handleDelete(entry); }}
                  title="削除"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Prompt dialog (new file / mkdir / rename) */}
      <Dialog open={prompt !== null} onOpenChange={(v) => !v && setPrompt(null)}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle className="text-sm">{prompt?.title}</DialogTitle>
          </DialogHeader>
          <input
            type="text"
            value={promptValue}
            onChange={(e) => setPromptValue(e.target.value)}
            placeholder={prompt?.placeholder}
            className="w-full px-3 py-2 bg-muted rounded-md text-sm font-mono outline-none"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && prompt) {
                prompt.onOk(promptValue);
                setPrompt(null);
              }
            }}
          />
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setPrompt(null)}>キャンセル</Button>
            <Button size="sm" onClick={() => { if (prompt) { prompt.onOk(promptValue); setPrompt(null); } }}>OK</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirm dialog */}
      <Dialog open={confirmDialog !== null} onOpenChange={(v) => !v && setConfirmDialog(null)}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle className="text-sm">{confirmDialog?.title}</DialogTitle>
          </DialogHeader>
          <div className="text-xs text-muted-foreground">{confirmDialog?.message}</div>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setConfirmDialog(null)}>キャンセル</Button>
            <Button
              size="sm"
              className="bg-red-600 hover:bg-red-700 text-white"
              onClick={() => {
                if (confirmDialog) confirmDialog.onConfirm();
                setConfirmDialog(null);
              }}
            >
              削除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
