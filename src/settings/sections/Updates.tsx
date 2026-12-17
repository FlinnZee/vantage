import { AnimatePresence, motion } from "motion/react";
import { ArrowSquareOut, ArrowsClockwise } from "@phosphor-icons/react";
import { useApp } from "../../store/app";
import { ago } from "../../lib/format";
import { Button, Switch } from "../../ui/controls";
import { APP_VERSION, RELEASES_URL } from "../../version";
import { openReleasePage, runUpdateCheck, useUpdates } from "../updates";
import { Group, Row, SectionHead } from "../ui";

/** Release notes are Markdown; this shows the first few lines as plain text. */
function noteLines(md: string | undefined): string[] {
  if (!md) return [];
  return md
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^#+\s*/, "")
        .replace(/^[-*]\s+/, "")
        .replace(/\*\*|__|`/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, 6);
}

export function UpdatesSection() {
  const updateCheck = useApp((s) => s.prefs.updateCheck);
  const setPrefs = useApp((s) => s.setPrefs);
  const { checking, info, checkedAt } = useUpdates();

  const state = checking ? "checking" : !info ? "idle" : info.error ? "error" : info.hasUpdate ? "available" : "current";
  const lines = noteLines(info?.notes);

  return (
    <div>
      <SectionHead title="Updates">New versions are published on GitHub. Vantage only checks for one; you download and install it yourself.</SectionHead>

      <div className="mb-6 flex items-end gap-5">
        <div>
          <div className="text-small text-ink-3">This is version</div>
          <div className="display mt-2 text-[44px] tabular-nums text-ink">{APP_VERSION}</div>
        </div>
        <div className="flex-1" />
        <Button tone="plain" icon={ArrowsClockwise} disabled={checking} onClick={() => void runUpdateCheck(true)}>
          {checking ? "Checking" : "Check for updates"}
        </Button>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        {state !== "idle" && (
          <motion.div
            key={state}
            initial={{ opacity: 0, y: 8, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ type: "spring", stiffness: 460, damping: 36 }}
            className={
              state === "available"
                ? "mb-6 rounded-card border border-[rgba(197,253,218,.3)] bg-[rgba(197,253,218,.05)] px-5 py-4 shadow-[0_0_40px_-18px_rgba(78,139,95,.9)]"
                : state === "error"
                  ? "mb-6 rounded-card border border-[rgba(255,107,98,.3)] bg-[rgba(255,107,98,.04)] px-5 py-4"
                  : "mb-6 rounded-card border border-wire bg-plate px-5 py-4"
            }
            role="status"
          >
            {state === "checking" && (
              <div className="flex items-center gap-3 text-body text-ink-2">
                <span className="joint" data-state="running" />
                Asking GitHub for the latest release
              </div>
            )}
            {state === "current" && info && (
              <div className="flex items-start gap-3">
                <span className="joint mt-[6px]" data-state="done" />
                <div>
                  <div className="text-body text-ink">You have the latest version.</div>
                  <div className="text-small text-ink-3">
                    {info.latest ? `The newest release is ${info.latest}.` : "No release has been published yet."} Checked{" "}
                    {checkedAt ? ago(checkedAt) : "just now"}.
                  </div>
                </div>
              </div>
            )}
            {state === "available" && info && (
              <div>
                <div className="flex items-start gap-3">
                  <span className="joint mt-[6px]" data-state="done" />
                  <div className="min-w-0 flex-1">
                    <div className="text-lead text-ink">Vantage {info.latest} is available</div>
                    <div className="text-small text-ink-3">
                      {info.publishedAt ? `Released ${ago(Date.parse(info.publishedAt))}. ` : ""}The installer replaces this version and keeps your cases.
                    </div>
                  </div>
                  <Button tone="primary" icon={ArrowSquareOut} onClick={() => void openReleasePage(info.url)}>
                    View release
                  </Button>
                </div>
                {lines.length > 0 && (
                  <ul className="mt-4 border-t border-[rgba(197,253,218,.14)] pt-3 text-small text-ink-2">
                    {lines.map((l, i) => (
                      <li key={i} className="py-0.5">
                        {l}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {state === "error" && info && (
              <div className="flex items-start gap-3">
                <span className="joint mt-[6px]" data-state="error" />
                <div className="min-w-0 flex-1">
                  <div className="text-body text-ink">The check did not finish.</div>
                  <div className="text-small text-ink-2">{info.error}</div>
                </div>
                <Button tone="quiet" size="sm" icon={ArrowSquareOut} onClick={() => void openReleasePage(RELEASES_URL)}>
                  Open the releases page
                </Button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <Group>
        <Row
          title="Check when Vantage starts"
          help="A few seconds after launch, the lookup engine asks GitHub for the latest release and nothing else, and tells you if it is newer. It goes through the proxy set in Engine settings, if there is one."
          control={<Switch checked={updateCheck} onChange={(v) => setPrefs({ updateCheck: v })} label="Check for updates when Vantage starts" />}
        />
        <Row
          title="All releases"
          help="Every version, with what changed in each."
          control={
            <Button tone="plain" size="sm" icon={ArrowSquareOut} onClick={() => void openReleasePage(RELEASES_URL)}>
              Open on GitHub
            </Button>
          }
        />
      </Group>
    </div>
  );
}
