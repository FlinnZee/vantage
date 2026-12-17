// In-app confirm and prompt dialogs, so nothing falls back to the browser's native boxes.

import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Button, TextField } from "./controls";
import { Dialog } from "./overlays";

interface Ask {
  kind: "confirm" | "prompt";
  title: string;
  body?: string;
  confirmLabel: string;
  danger?: boolean;
  initial?: string;
  resolve: (v: string | boolean | null) => void;
}

const useAsk = create<{ current: Ask | null }>(() => ({ current: null }));

export function confirmAsk(opts: { title: string; body?: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) =>
    useAsk.setState({
      current: { kind: "confirm", title: opts.title, body: opts.body, confirmLabel: opts.confirmLabel ?? "Confirm", danger: opts.danger, resolve: (v) => resolve(v === true) },
    })
  );
}

export function promptAsk(opts: { title: string; body?: string; initial?: string; confirmLabel?: string }): Promise<string | null> {
  return new Promise((resolve) =>
    useAsk.setState({
      current: {
        kind: "prompt",
        title: opts.title,
        body: opts.body,
        initial: opts.initial,
        confirmLabel: opts.confirmLabel ?? "Save",
        resolve: (v) => resolve(typeof v === "string" ? v : null),
      },
    })
  );
}

export function AskHost() {
  const current = useAsk((s) => s.current);
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (current?.kind === "prompt") {
      setValue(current.initial ?? "");
      requestAnimationFrame(() => input.current?.select());
    }
  }, [current]);

  const close = (v: string | boolean | null) => {
    current?.resolve(v);
    useAsk.setState({ current: null });
  };

  return (
    <Dialog open={!!current} onClose={() => close(current?.kind === "confirm" ? false : null)} width={420} label={current?.title ?? "Dialog"}>
      {current && (
        <form
          className="p-5"
          onSubmit={(e) => {
            e.preventDefault();
            close(current.kind === "confirm" ? true : value.trim() || null);
          }}
        >
          <div className="text-h3 text-ink display-soft">{current.title}</div>
          {current.body && <p className="mt-2 text-body leading-relaxed text-ink-2">{current.body}</p>}
          {current.kind === "prompt" && <TextField ref={input} className="mt-4" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />}
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" tone="quiet" onClick={() => close(current.kind === "confirm" ? false : null)}>
              Cancel
            </Button>
            <Button type="submit" tone={current.danger ? "danger" : "primary"} autoFocus={current.kind === "confirm"}>
              {current.confirmLabel}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
