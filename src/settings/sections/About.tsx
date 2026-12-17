import { motion } from "motion/react";
import { ArrowSquareOut, PlayCircle } from "@phosphor-icons/react";
import { LogoMark, Wordmark } from "../../brand/Logo";
import { useApp } from "../../store/app";
import { openExternal } from "../../lib/pivot";
import { Button } from "../../ui/controls";
import { APP_VERSION, REPO } from "../../version";

const REPO_URL = `https://github.com/${REPO}`;

export function AboutSection() {
  const engine = useApp((s) => s.backend.version);
  const replay = useApp((s) => s.replayOnboarding);

  return (
    <div>
      <div className="relative overflow-hidden rounded-panel border border-wire bg-ground px-7 pb-7 pt-8">
        <div aria-hidden className="dot-field dot-field-fade absolute inset-0 opacity-70" />
        <div
          aria-hidden
          className="pointer-events-none absolute -left-10 -top-16 h-[260px] w-[260px]"
          style={{ background: "radial-gradient(closest-side, rgba(78,139,95,.32), transparent)" }}
        />
        <div className="relative flex items-center gap-6">
          <motion.div
            initial={{ scale: 0.85, rotate: -6, opacity: 0 }}
            animate={{ scale: 1, rotate: 0, opacity: 1 }}
            transition={{ type: "spring", stiffness: 260, damping: 18 }}
            className="flex h-[104px] w-[104px] flex-none items-center justify-center rounded-[26px] border border-wire-hi bg-plate shadow-[0_30px_60px_-24px_rgba(0,0,0,.9),inset_0_1px_0_rgba(255,255,255,.04)]"
          >
            <LogoMark size={64} className="text-ink" />
          </motion.div>
          <div className="min-w-0">
            <Wordmark className="block text-[46px] leading-none text-ink" />
            <div className="mt-2.5 text-body text-ink-2">
              Version {APP_VERSION}, made by <span className="text-ink">dr.v0id</span>
            </div>
          </div>
        </div>
        <p className="relative mt-7 max-w-[58ch] text-body leading-[21px] text-ink-2">
          A desktop workbench for open-source investigation. Give it an email, a username, a domain, an IP address, a phone number or a wallet, and every source
          you allow links what it finds into one case you can see, question and export.
        </p>
      </div>

      <dl className="mt-6 grid grid-cols-[140px_1fr] gap-x-6 gap-y-3 text-body">
        <dt className="text-ink-3">Licence</dt>
        <dd className="text-ink">MIT. Free to use, change and share.</dd>
        <dt className="text-ink-3">Source code</dt>
        <dd>
          <button
            type="button"
            onClick={() => void openExternal(REPO_URL)}
            className="ident text-small text-mint-2 underline decoration-[rgba(143,227,176,.35)] underline-offset-2 hover:text-mint"
          >
            github.com/{REPO}
          </button>
        </dd>
        <dt className="text-ink-3">Open-source notices</dt>
        <dd>
          <span className="text-ink">Vantage is built on open-source software. Their licences are in </span>
          <button
            type="button"
            onClick={() => void openExternal(`${REPO_URL}/blob/main/THIRD_PARTY_NOTICES.txt`)}
            className="text-mint-2 underline decoration-[rgba(143,227,176,.35)] underline-offset-2 hover:text-mint"
          >
            the notices file
          </button>
          <span className="text-ink">, also installed next to Vantage.</span>
        </dd>
        <dt className="text-ink-3">Security</dt>
        <dd>
          <span className="text-ink">Found a vulnerability? Report it privately, as </span>
          <button
            type="button"
            onClick={() => void openExternal(`${REPO_URL}/security/policy`)}
            className="text-mint-2 underline decoration-[rgba(143,227,176,.35)] underline-offset-2 hover:text-mint"
          >
            the security policy
          </button>
          <span className="text-ink"> explains.</span>
        </dd>
        <dt className="text-ink-3">Lookup engine</dt>
        <dd className="text-ink">{engine ? `Version ${engine}, running on this machine` : "Not running right now"}</dd>
      </dl>

      <section className="mt-8 rounded-card border border-wire bg-plate px-5 py-4">
        <h3 className="text-body font-[600] text-ink">Use it responsibly</h3>
        <p className="mt-2 text-small leading-[18px] text-ink-2">
          Vantage only reads what is already public, but putting public pieces together can still hurt someone. Look into yourself, into people who have asked
          you to, or within the law and the rules of an engagement you are part of. Do not use it to stalk, harass, dox or intimidate anyone. Results can be
          wrong or out of date; check before you act on them.
        </p>
      </section>

      <div className="mt-6 flex items-center gap-2">
        <Button tone="plain" icon={PlayCircle} onClick={replay}>
          Replay the intro
        </Button>
        <Button tone="quiet" icon={ArrowSquareOut} onClick={() => void openExternal(REPO_URL)}>
          View on GitHub
        </Button>
      </div>
    </div>
  );
}
