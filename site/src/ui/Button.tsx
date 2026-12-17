import type { ReactNode } from "react";
import { DownloadSimple, GithubLogo } from "@phosphor-icons/react";
import { cn } from "@app/lib/cn";
import { RELEASES_LATEST, REPO } from "../lib/links";


/** Download now: opens the latest release page on GitHub, never a file. */
export function DownloadButton({ size = "md", className }: { size?: "md" | "nav" | "xl"; className?: string }) {
  return (
    <a className={cn("btn btn-primary", size !== "md" && `btn-${size}`, className)} href={RELEASES_LATEST} target="_blank" rel="noopener">
      <DownloadSimple size={size === "nav" ? 16 : 18} aria-hidden />
      Download now
    </a>
  );
}

/** View the source: opens the repository on GitHub. */
export function SourceButton({ className }: { className?: string }) {
  return (
    <a className={cn("btn btn-secondary", className)} href={REPO} target="_blank" rel="noopener">
      <GithubLogo size={18} aria-hidden />
      View the source
    </a>
  );
}

/** An inline link that leaves the page. */
export function OutLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a className={cn("link", className)} href={href} target="_blank" rel="noopener">
      {children}
    </a>
  );
}
