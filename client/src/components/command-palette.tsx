import { useState, useEffect, useCallback, useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Search, Terminal, Sparkles } from "lucide-react";

type Provider = "claude" | "codex" | "gemini" | "unknown";

interface Command {
  name: string;
  insertText?: string;
  description: string;
  type: "builtin" | "command" | "skill";
}

interface CommandPaletteProps {
  open: boolean;
  provider: Provider;
  onClose: () => void;
  onSelect: (command: string) => void;
}

export function CommandPalette({ open, provider, onClose, onSelect }: CommandPaletteProps) {
  const [commands, setCommands] = useState<Command[]>([]);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const loadCommands = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (provider !== "unknown") params.set("provider", provider);
      const res = await fetch(`/commands${params.size > 0 ? `?${params.toString()}` : ""}`);
      if (res.ok) {
        const data = await res.json();
        setCommands(data.commands);
      }
    } catch {}
  }, [provider]);

  useEffect(() => {
    if (open) {
      loadCommands();
      setQuery("");
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [open, loadCommands]);

  const filtered = commands.filter(
    (c) =>
      c.name.toLowerCase().includes(query.toLowerCase()) ||
      c.description.toLowerCase().includes(query.toLowerCase())
  );

  const skills = filtered.filter((c) => c.type === "skill");
  const customCommands = filtered.filter((c) => c.type === "command");
  const builtins = filtered.filter((c) => c.type === "builtin");

  const handleSelect = (cmd: Command) => {
    onSelect(cmd.insertText || cmd.name);
    onClose();
  };

  const title = provider === "codex"
    ? "$ Skills"
    : provider === "gemini"
      ? "Commands / Skills"
      : provider === "claude"
        ? "Skills / Commands"
        : "Skills";
  const placeholder = provider === "codex"
    ? "Codex skills を検索..."
    : provider === "gemini"
      ? "Gemini commands / skills を検索..."
      : "コマンドやスキルを検索...";

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm max-h-[70dvh] flex flex-col p-0 gap-0">
        <DialogHeader className="px-4 py-3 border-b shrink-0">
          <DialogTitle className="text-sm font-mono">
            {title}
          </DialogTitle>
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
              placeholder={placeholder}
              className="bg-transparent text-sm font-mono w-full outline-none placeholder:text-muted-foreground"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {builtins.length > 0 && (
            <>
              <div className="px-4 py-1.5 text-[0.625rem] uppercase tracking-wider text-muted-foreground font-semibold">
                Built-in
              </div>
              {builtins.map((cmd) => (
                <button
                  key={cmd.name}
                  onClick={() => handleSelect(cmd)}
                  className="flex items-center gap-2 w-full px-4 py-2.5 text-sm hover:bg-accent text-left"
                >
                  <Terminal className="h-4 w-4 text-muted-foreground shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-medium">{cmd.name}</span>
                    </div>
                    {cmd.description && (
                      <div className="text-[0.6875rem] text-muted-foreground truncate">{cmd.description}</div>
                    )}
                  </div>
                </button>
              ))}
            </>
          )}

          {customCommands.length > 0 && (
            <>
              <div className="px-4 py-1.5 text-[0.625rem] uppercase tracking-wider text-muted-foreground font-semibold">
                Commands
              </div>
              {customCommands.map((cmd) => (
                <button
                  key={cmd.name}
                  onClick={() => handleSelect(cmd)}
                  className="flex items-center gap-2 w-full px-4 py-2.5 text-sm hover:bg-accent text-left"
                >
                  <Terminal className="h-4 w-4 text-muted-foreground shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-medium">{cmd.name}</span>
                    </div>
                    {cmd.description && (
                      <div className="text-[0.6875rem] text-muted-foreground truncate">{cmd.description}</div>
                    )}
                  </div>
                </button>
              ))}
            </>
          )}

          {skills.length > 0 && (
            <>
              <div className="px-4 py-1.5 text-[0.625rem] uppercase tracking-wider text-muted-foreground font-semibold">
                Skills
              </div>
              {skills.map((cmd) => (
                <button
                  key={cmd.name}
                  onClick={() => handleSelect(cmd)}
                  className="flex items-center gap-2 w-full px-4 py-2.5 text-sm hover:bg-accent text-left"
                >
                  <Sparkles className="h-4 w-4 text-purple-400 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-medium">{cmd.name}</span>
                    </div>
                    {cmd.description && (
                      <div className="text-[0.6875rem] text-muted-foreground truncate">{cmd.description}</div>
                    )}
                  </div>
                </button>
              ))}
            </>
          )}

          {filtered.length === 0 && (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              {provider === "codex" ? "Codex skill が見つかりません" : provider === "gemini" ? "Gemini command / skill が見つかりません" : "見つかりません"}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
