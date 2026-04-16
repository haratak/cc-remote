import { useState, useEffect, useCallback, useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Folder, FileText, ChevronLeft, Search, Pencil } from "lucide-react";

interface FileEntry {
  name: string;
  isDir: boolean;
  path: string;
}

interface FileBrowserProps {
  open: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
  onEdit?: (path: string, cwd: string) => void;
}

export function FileBrowser({ open, onClose, onSelect, onEdit }: FileBrowserProps) {
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [searchResults, setSearchResults] = useState<FileEntry[]>([]);
  const [dir, setDir] = useState("");
  const [cwd, setCwd] = useState("");
  const [query, setQuery] = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);

  const isSearching = query.length > 0;

  const loadFiles = useCallback(async (targetDir: string) => {
    try {
      const params = targetDir ? `?dir=${encodeURIComponent(targetDir)}` : "";
      const res = await fetch(`/files${params}`);
      if (res.ok) {
        const data = await res.json();
        setFiles(data.files);
        setDir(data.dir);
        setCwd(data.cwd);
      }
    } catch {}
  }, []);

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
    if (open) {
      loadFiles("");
      setQuery("");
      setSearchResults([]);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [open, loadFiles]);

  useEffect(() => {
    clearTimeout(searchTimer.current);
    if (query.trim()) {
      searchTimer.current = setTimeout(() => searchFiles(query), 200);
    } else {
      setSearchResults([]);
    }
    return () => clearTimeout(searchTimer.current);
  }, [query, searchFiles]);

  const handleClick = (entry: FileEntry) => {
    if (entry.isDir) {
      setQuery("");
      setSearchResults([]);
      loadFiles(entry.path);
    } else {
      onSelect(entry.path);
      onClose();
    }
  };

  const goUp = () => {
    if (dir === "." || dir === "") return;
    const parent = dir.split("/").slice(0, -1).join("/");
    loadFiles(parent);
  };

  const hasSelectionInside = (node: Node) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;

    for (let index = 0; index < selection.rangeCount; index += 1) {
      if (selection.getRangeAt(index).intersectsNode(node)) return true;
    }
    return false;
  };

  const displayFiles = isSearching ? searchResults : files;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm max-h-[70dvh] flex flex-col p-0 gap-0">
        <DialogHeader className="px-4 py-3 border-b shrink-0">
          <DialogTitle className="text-sm font-mono">
            @ ファイル選択
          </DialogTitle>
          <div className="text-xs text-muted-foreground font-mono truncate">
            {cwd}/{dir !== "." ? dir : ""}
          </div>
        </DialogHeader>

        {/* Search */}
        <div className="px-3 py-2 border-b shrink-0">
          <div className="flex items-center gap-2 bg-muted rounded-md px-3 py-1.5">
            <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ファイル名で検索..."
              className="bg-transparent text-sm font-mono w-full outline-none placeholder:text-muted-foreground"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {!isSearching && dir && dir !== "." && (
            <button
              onClick={goUp}
              className="flex items-center gap-2 w-full px-4 py-2.5 text-sm hover:bg-accent text-left text-muted-foreground"
            >
              <ChevronLeft className="h-4 w-4" />
              ..
            </button>
          )}
          {displayFiles.map((entry) => (
            <div
              key={entry.path}
              className="flex items-center w-full px-4 py-2.5 hover:bg-accent group"
            >
              <div
                role="button"
                tabIndex={0}
                onClick={(event) => {
                  if (hasSelectionInside(event.currentTarget)) return;
                  handleClick(entry);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  handleClick(entry);
                }}
                className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer text-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                {entry.isDir ? (
                  <Folder className="h-4 w-4 text-blue-400 shrink-0" />
                ) : (
                  <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                )}
                <span className="truncate select-text font-mono text-xs">
                  {isSearching ? entry.path : entry.name}
                </span>
              </div>
              {!entry.isDir && onEdit && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(entry.path, cwd);
                    onClose();
                  }}
                  className="shrink-0 ml-2 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
                  title="編集"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
          {displayFiles.length === 0 && (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              {isSearching ? "見つかりません" : "Empty directory"}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
