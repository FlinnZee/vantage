import { memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowsClockwise } from "@phosphor-icons/react";
import type { KeyInfo, KeyStore } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { Button, TextField } from "../../ui/controls";
import { useKeys } from "../keys";
import { useSettingsNav } from "../nav";
import { Feedback, SectionHead, readableError } from "../ui";

export function KeysSection() {
  const status = useApp((s) => s.backend.status);
  const retry = useApp((s) => s.retryBackend);
  const load = useKeys((s) => s.load);
  const refresh = useKeys((s) => s.refresh);
  const online = status === "online";

  useEffect(() => {
    if (online) void refresh();
  }, [online, refresh]);

  const store = load.state === "ready" ? load.data.store : null;

  return (
    <div>
      <SectionHead title="API keys">
        <Intro store={store} />
      </SectionHead>

      {!online ? (
        <Notice
          title={status === "booting" ? "The lookup engine is starting." : "The lookup engine is not answering."}
          body="Keys are saved and checked by the engine, so this page fills in once it is running. Vantage keeps trying in the background."
          action={
            status !== "booting" && (
              <Button tone="plain" size="sm" className="mt-4" icon={ArrowsClockwise} onClick={() => void retry()}>
                Check again
              </Button>
            )
          }
        />
      ) : load.state === "error" ? (
        <Notice
          tone="bad"
          title="The list of API keys could not be read."
          body={load.message}
          action={
            <Button tone="plain" size="sm" className="mt-4" icon={ArrowsClockwise} onClick={() => void refresh()}>
              Try again
            </Button>
          }
        />
      ) : load.state !== "ready" ? (
        <div className="flex items-center gap-2.5 px-1 py-6 text-small text-ink-3">
          <span className="joint" data-state="running" />
          Checking which keys are saved
        </div>
      ) : (
        <>
          <StoreLine store={load.data.store} />
          {load.data.keys.length ? (
            <ul className="overflow-hidden rounded-card border border-wire bg-plate">
              {load.data.keys.map((k) => (
                <KeyRow key={k.name} k={k} canSave={load.data.store.available} />
              ))}
            </ul>
          ) : (
            <p className="rounded-card border border-wire bg-plate px-4 py-8 text-center text-small text-ink-3">No source in this version needs an API key.</p>
          )}
        </>
      )}
    </div>
  );
}

/** What the page says about where keys go. It must stay true when this system has no store Vantage can use. */
function Intro({ store }: { store: KeyStore | null }) {
  const lead = "Some sources only answer with a key from their own service.";
  if (store && !store.available) {
    // the line below the heading says why this system has none
    return (
      <>
        {lead} Vantage never keeps keys in its own files, only in a system credential store.
      </>
    );
  }
  return (
    <>
      {lead} Vantage keeps each key in {store?.name ?? "your system's credential store"}, never in its own files, and reads it only while a search runs. Once
      saved, a key is never shown again.
    </>
  );
}

function Notice({ title, body, action, tone }: { title: string; body: string; action?: ReactNode; tone?: "bad" }) {
  return (
    <div
      className={cn(
        "flex flex-col items-start rounded-card border px-5 py-6",
        tone === "bad" ? "border-[rgba(255,107,98,.3)] bg-[rgba(255,107,98,.05)]" : "border-wire bg-plate",
      )}
    >
      <p className="text-body text-ink">{title}</p>
      <p className="mt-1 max-w-[56ch] text-small text-ink-3">{body}</p>
      {action}
    </div>
  );
}

function StoreLine({ store }: { store: KeyStore }) {
  if (!store.available) {
    return (
      <div className="mb-5 rounded-card border border-[rgba(255,107,98,.3)] bg-[rgba(255,107,98,.05)] px-4 py-3">
        <div className="flex items-center gap-2.5 text-body text-ink">
          <span className="joint" data-state="error" />
          Keys cannot be saved on this system
        </div>
        <p className="mt-1 max-w-[60ch] pl-[16px] text-small leading-[17px] text-ink-2">{store.message}</p>
      </div>
    );
  }
  if (store.message) {
    // the store is there but could not be read, e.g. a keyring that is still locked
    return (
      <div className="mb-5 rounded-card border border-wire bg-plate px-4 py-3">
        <div className="flex items-center gap-2.5 text-body text-ink">
          <span className="joint" data-state="error" />
          Kept in {store.name}, which could not be read
        </div>
        <p className="mt-1 max-w-[60ch] pl-[16px] text-small leading-[17px] text-ink-2">{store.message}</p>
      </div>
    );
  }
  return (
    <div className="mb-4 flex items-center gap-2.5 px-1 text-small text-ink-3">
      <span className="joint" data-state="done" />
      <span>
        Kept in <span className="text-ink-2">{store.name}</span>
      </span>
    </div>
  );
}

/** "Shodan API key", but "WhoisXML API key" rather than "WhoisXML API API key". */
function keyLabel(service: string): string {
  return /\bAPI$/.test(service) ? `${service} key` : `${service} API key`;
}

function stateText(k: KeyInfo): { joint: "done" | "skipped" | "error"; text: string } {
  if (k.set === true) return { joint: "done", text: "Key saved" };
  if (k.set === null) return { joint: "error", text: "Could not check" };
  return { joint: "skipped", text: "No key" };
}

const KeyRow = memo(function KeyRow({ k, canSave }: { k: KeyInfo; canSave: boolean }) {
  const save = useKeys((s) => s.save);
  const clear = useKeys((s) => s.clear);
  const focusKey = useSettingsNav((s) => s.focusKey);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [result, setResult] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLLIElement>(null);
  const id = useId();
  const showField = canSave && (k.set !== true || editing);
  const st = stateText(k);

  // brought here from a source's "Add key": scroll to this row and get the field ready
  useEffect(() => {
    if (focusKey !== k.name) return;
    useSettingsNav.setState({ focusKey: undefined });
    if (k.set === true) setEditing(true);
    requestAnimationFrame(() => {
      row.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      input.current?.focus({ preventScroll: true });
    });
  }, [focusKey, k.name, k.set]);

  useEffect(() => {
    if (editing) requestAnimationFrame(() => input.current?.focus());
  }, [editing]);

  useEffect(() => {
    if (result?.tone !== "good") return;
    const t = window.setTimeout(() => setResult(null), 5000);
    return () => window.clearTimeout(t);
  }, [result]);

  const submit = async () => {
    if (!value.trim() || busy) return;
    setBusy("save");
    setResult(null);
    try {
      const text = await save(k.name, value);
      setValue("");
      setEditing(false);
      setResult({ tone: "good", text });
    } catch (e) {
      setResult({ tone: "bad", text: readableError(e, "The key was not saved.") });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (busy) return;
    setBusy("clear");
    setResult(null);
    try {
      setResult({ tone: "good", text: await clear(k.name) });
      setEditing(false);
    } catch (e) {
      setResult({ tone: "bad", text: readableError(e, "The key was not removed.") });
    } finally {
      setBusy(null);
    }
  };

  return (
    <li ref={row} className="border-t border-wire px-4 py-4 first:border-t-0">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-body text-ink">{k.service}</div>
          <p className="mt-0.5 max-w-[56ch] text-small leading-[17px] text-ink-2">{k.adds}</p>
        </div>
        <span className={cn("flex flex-none items-center gap-2 pt-0.5 text-small", k.set ? "text-mint" : "text-ink-3")}>
          <span className="joint" data-state={st.joint} />
          {st.text}
        </span>
      </div>

      <dl className="mt-2.5 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1 text-small leading-[17px]">
        <dt className="text-ink-3">Get a key</dt>
        <dd className="text-ink-2">{k.where}</dd>
        <dt className="text-ink-3">Used by</dt>
        <dd className="text-ink-2">{k.sources.map((s) => s.name).join(", ")}</dd>
      </dl>

      {canSave && (
        <div className="mt-3.5">
          {showField ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <label htmlFor={id} className="sr-only">
                {keyLabel(k.service)}
              </label>
              <TextField
                id={id}
                ref={input}
                type="password"
                autoComplete="off"
                name={`vantage-key-${k.name}`}
                placeholder={k.set ? `Paste a new ${k.service} key` : `Paste your ${k.service} key`}
                value={value}
                maxLength={2048}
                onChange={(e) => {
                  setValue(e.target.value);
                  setResult(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && editing) {
                    e.stopPropagation();
                    setEditing(false);
                    setValue("");
                  }
                }}
                className="flex-1"
              />
              <Button type="submit" tone="primary" disabled={!value.trim() || busy !== null}>
                {busy === "save" ? "Saving" : "Save key"}
              </Button>
              {editing && (
                <Button
                  type="button"
                  tone="quiet"
                  onClick={() => {
                    setEditing(false);
                    setValue("");
                  }}
                >
                  Cancel
                </Button>
              )}
            </form>
          ) : (
            <div className="flex items-center gap-2">
              <Button
                tone="plain"
                size="sm"
                disabled={busy !== null}
                onClick={() => {
                  setResult(null);
                  setEditing(true);
                }}
              >
                Replace key
              </Button>
              <Button tone="danger" size="sm" disabled={busy !== null} onClick={() => void remove()}>
                {busy === "clear" ? "Removing" : "Remove key"}
              </Button>
            </div>
          )}
        </div>
      )}

      <AnimatePresence>
        {result && (
          <motion.div initial={{ height: 0 }} animate={{ height: "auto" }} exit={{ height: 0 }} className="overflow-hidden">
            <div className="pt-2.5">
              <Feedback tone={result.tone}>{result.text}</Feedback>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
});
