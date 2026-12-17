import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { DownloadSimple, FolderOpen, Trash } from "@phosphor-icons/react";
import { useApp } from "../../store/app";
import { hasContent } from "../../store/merge";
import { plural } from "../../lib/format";
import { Button, TextField } from "../../ui/controls";
import { exportCaseFile, importCaseFile } from "../../report/files";
import { Group, Row, SectionHead } from "../ui";

const CONFIRM_WORD = "delete";

export function DataSection() {
  const index = useApp((s) => s.index);
  const doc = useApp((s) => s.doc);
  const empty = !hasContent(doc);
  const results = index.reduce((n, m) => n + m.entityCount, 0);

  return (
    <div>
      <SectionHead title="Data">
        Cases are kept in Vantage&apos;s own storage on this machine. Nothing is uploaded anywhere; a case leaves only when you save it as a file or export it.
      </SectionHead>

      <div className="mb-6 flex gap-10">
        <Stat value={index.length} label={index.length === 1 ? "case on this machine" : "cases on this machine"} />
        <Stat value={results} label={results === 1 ? "result across them" : "results across them"} />
      </div>

      <Group>
        <Row
          title="Save this case as a file"
          help={
            empty
              ? "This case is empty, so there is nothing to save yet."
              : `Writes ${doc.name} to a .vantage file you can keep, send, or open on another machine.`
          }
          control={
            <Button tone="plain" icon={DownloadSimple} disabled={empty} onClick={() => void exportCaseFile()}>
              Save as file
            </Button>
          }
        />
        <Row
          title="Open a case file"
          help="Adds a .vantage file to your cases and opens it. The file itself is left as it is."
          control={
            <Button tone="plain" icon={FolderOpen} onClick={() => void importCaseFile()}>
              Open file
            </Button>
          }
        />
      </Group>

      <DeleteAll count={index.length} />
    </div>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <div className="display text-[34px] tabular-nums text-ink">{value}</div>
      <div className="mt-1.5 text-small text-ink-3">{label}</div>
    </div>
  );
}

function DeleteAll({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const armed = typed.trim().toLowerCase() === CONFIRM_WORD;

  useEffect(() => {
    if (open) requestAnimationFrame(() => input.current?.focus());
    else setTyped("");
  }, [open]);

  const run = async () => {
    if (!armed || busy) return;
    setBusy(true);
    try {
      await useApp.getState().deleteAllCases();
      useApp.getState().toast(`Deleted ${plural(count, "case")} from this machine`, "neutral");
    } catch {
      useApp.getState().toast("Vantage could not finish deleting your cases. Try again.", "bad");
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <div className="mt-8 rounded-card border border-[rgba(255,107,98,.22)] px-4 py-4">
      <div className="flex items-start gap-6">
        <div className="min-w-0 flex-1">
          <div className="text-body text-ink">Delete all cases</div>
          <div className="mt-1 max-w-[56ch] text-small leading-[17px] text-ink-3">
            Removes every case and everything on its board from this machine. Files you saved are not touched. This cannot be undone.
          </div>
        </div>
        {!open && (
          <Button tone="danger" icon={Trash} disabled={count === 0} onClick={() => setOpen(true)}>
            Delete all
          </Button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.form
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 38 }}
            className="overflow-hidden"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <div className="pt-4">
              <label htmlFor={id} className="block text-small text-ink-2">
                Type <span className="ident text-ink">{CONFIRM_WORD}</span> to confirm you want {plural(count, "case")} gone.
              </label>
              <div className="mt-2 flex items-center gap-2">
                <TextField
                  id={id}
                  ref={input}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setOpen(false);
                    }
                  }}
                  autoComplete="off"
                  className="max-w-[220px]"
                />
                <Button type="submit" tone="danger" icon={Trash} disabled={!armed || busy}>
                  {busy ? "Deleting" : `Delete ${plural(count, "case")}`}
                </Button>
                <Button type="button" tone="quiet" onClick={() => setOpen(false)}>
                  Keep them
                </Button>
              </div>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
    </div>
  );
}
