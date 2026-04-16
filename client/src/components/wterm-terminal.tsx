import { useEffect, useRef, useState } from "react";
import { Terminal, type TerminalHandle } from "@wterm/react";

interface WTermFrame {
  target: string;
  mode: "replace" | "append";
  ansi: string;
  plain: string;
}

interface WTermTerminalProps {
  frame: WTermFrame | null;
}

export function WTermTerminal({ frame }: WTermTerminalProps) {
  const terminalRef = useRef<TerminalHandle | null>(null);
  const lastFrameRef = useRef<WTermFrame | null>(null);
  const queuedFramesRef = useRef<WTermFrame[]>([]);
  const [instanceKey, setInstanceKey] = useState(0);

  useEffect(() => {
    if (!frame) {
      lastFrameRef.current = null;
      queuedFramesRef.current = [];
      return;
    }

    const previous = lastFrameRef.current;
    const shouldReset = previous !== null && (previous.target !== frame.target || frame.mode === "replace");

    lastFrameRef.current = frame;

    if (shouldReset) {
      queuedFramesRef.current = frame.plain ? [frame] : [];
      setInstanceKey((current) => current + 1);
      return;
    }

    const terminal = terminalRef.current;
    if (terminal?.instance) {
      if (frame.plain) terminal.write(frame.plain);
      return;
    }

    queuedFramesRef.current.push(frame);
  }, [frame]);

  return (
    <Terminal
      key={instanceKey}
      ref={terminalRef}
      autoResize
      className="cc-wterm h-full"
      cursorBlink={false}
      onReady={() => {
        const terminal = terminalRef.current;
        if (!terminal) return;

        for (const queued of queuedFramesRef.current) {
          if (queued.plain) terminal.write(queued.plain);
        }
        queuedFramesRef.current = [];
      }}
    />
  );
}
