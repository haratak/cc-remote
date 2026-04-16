import { useState, useEffect, useCallback } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Folder, ChevronLeft, ChevronRight } from "lucide-react";

interface DirEntry {
  name: string;
  path: string;
}

interface NewSessionProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

export function NewSession({ open, onClose, onCreated }: NewSessionProps) {
  const [name, setName] = useState("");
  const [currentDir, setCurrentDir] = useState("");
  const [dirs, setDirs] = useState<DirEntry[]>([]);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  const loadDirs = useCallback(async (dir?: string) => {
    try {
      const params = dir ? `?dir=${encodeURIComponent(dir)}` : "";
      const res = await fetch(`/dirs${params}`);
      if (res.ok) {
        const data = await res.json();
        setCurrentDir(data.current);
        setDirs(data.dirs);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (open) {
      setName("");
      setError("");
      loadDirs();
    }
  }, [open, loadDirs]);

  const goUp = () => {
    const parent = currentDir.split("/").slice(0, -1).join("/") || "/";
    loadDirs(parent);
  };

  const create = async () => {
    if (!name.trim()) { setError("セッション名を入力"); return; }
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/session/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), dir: currentDir }),
      });
      if (res.ok) {
        onCreated();
        onClose();
      } else {
        const data = await res.json();
        setError(data.error || "作成に失敗");
      }
    } catch {
      setError("接続エラー");
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm max-h-[75dvh] flex flex-col p-0 gap-0">
        <DialogHeader className="px-4 py-3 border-b shrink-0">
          <DialogTitle className="text-sm font-mono">
            + 新しいセッション
          </DialogTitle>
        </DialogHeader>

        {/* Session name */}
        <div className="px-4 py-3 border-b shrink-0">
          <label className="text-[0.6875rem] text-muted-foreground mb-1 block">セッション名</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") create(); }}
            placeholder="my-project"
            className="w-full bg-muted rounded-md px-3 py-1.5 text-sm font-mono outline-none placeholder:text-muted-foreground"
            autoFocus
          />
        </div>

        {/* Directory picker */}
        <div className="px-4 py-2 border-b shrink-0">
          <label className="text-[0.6875rem] text-muted-foreground mb-1 block">作業ディレクトリ</label>
          <div className="text-xs font-mono text-foreground truncate bg-muted rounded px-2 py-1">
            {currentDir}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto min-h-0">
          <button
            onClick={goUp}
            className="flex items-center gap-2 w-full px-4 py-2 text-sm hover:bg-accent text-left text-muted-foreground"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span className="text-xs">..</span>
          </button>
          {dirs.map((d) => (
            <button
              key={d.path}
              onClick={() => loadDirs(d.path)}
              className="flex items-center gap-2 w-full px-4 py-2 text-sm hover:bg-accent text-left"
            >
              <Folder className="h-3.5 w-3.5 text-blue-400 shrink-0" />
              <span className="truncate font-mono text-xs flex-1">{d.name}</span>
              <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />
            </button>
          ))}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t shrink-0">
          {error && <div className="text-xs text-red-500 mb-2">{error}</div>}
          <Button
            className="w-full h-8 text-xs"
            onClick={create}
            disabled={creating}
          >
            {creating ? "作成中..." : "セッションを作成"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
