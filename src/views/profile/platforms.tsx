// Brand glyphs for the platforms the username footprint checks. Anything we do
// not have a mark for falls back to the generic account icon, so a new site in
// the backend list never breaks the view.

import {
  BehanceLogo,
  ChatsCircle,
  CodeBlock,
  CodepenLogo,
  Coffee,
  DevToLogo,
  DiscordLogo,
  DribbbleLogo,
  FacebookLogo,
  FediverseLogo,
  GameController,
  GithubLogo,
  GitlabLogo,
  GoodreadsLogo,
  InstagramLogo,
  Key,
  LastfmLogo,
  LinkedinLogo,
  LinktreeLogo,
  MastodonLogo,
  MediumLogo,
  Package,
  PatreonLogo,
  PersonSimpleRun,
  PinterestLogo,
  RedditLogo,
  ReplitLogo,
  SnapchatLogo,
  SoundcloudLogo,
  SpotifyLogo,
  StackOverflowLogo,
  SteamLogo,
  TelegramLogo,
  ThreadsLogo,
  TiktokLogo,
  TumblrLogo,
  TwitchLogo,
  UserCircle,
  XLogo,
  YoutubeLogo,
  type Icon,
} from "@phosphor-icons/react";
import type { Entity } from "../../engine/types";
import { cn } from "../../lib/cn";
import { TYPE_META } from "../../lib/entity";

const GLYPHS: Record<string, Icon> = {
  github: GithubLogo,
  "github gist": GithubLogo,
  gitlab: GitlabLogo,
  codeberg: CodeBlock,
  bitbucket: CodeBlock,
  sourceforge: CodeBlock,
  replit: ReplitLogo,
  "dev.to": DevToLogo,
  codepen: CodepenLogo,
  npm: Package,
  pypi: Package,
  "docker hub": Package,
  "stack overflow": StackOverflowLogo,
  stackoverflow: StackOverflowLogo,
  keybase: Key,
  reddit: RedditLogo,
  medium: MediumLogo,
  tumblr: TumblrLogo,
  patreon: PatreonLogo,
  mastodon: MastodonLogo,
  bluesky: FediverseLogo,
  linktree: LinktreeLogo,
  "chess.com": GameController,
  lichess: GameController,
  steam: SteamLogo,
  twitch: TwitchLogo,
  soundcloud: SoundcloudLogo,
  spotify: SpotifyLogo,
  "last.fm": LastfmLogo,
  youtube: YoutubeLogo,
  dribbble: DribbbleLogo,
  behance: BehanceLogo,
  goodreads: GoodreadsLogo,
  "ko-fi": Coffee,
  buymeacoffee: Coffee,
  telegram: TelegramLogo,
  snapchat: SnapchatLogo,
  pinterest: PinterestLogo,
  instagram: InstagramLogo,
  facebook: FacebookLogo,
  threads: ThreadsLogo,
  tiktok: TiktokLogo,
  x: XLogo,
  twitter: XLogo,
  linkedin: LinkedinLogo,
  discord: DiscordLogo,
  disqus: ChatsCircle,
  strava: PersonSimpleRun,
};

export function platformGlyph(platform: string): Icon {
  return GLYPHS[platform.trim().toLowerCase()] ?? UserCircle;
}

/** The glyph a result is best recognised by: the site's mark for accounts, the type icon otherwise. */
export function entityGlyph(e: Entity): Icon {
  if (e.type === "account") return platformGlyph(e.props?.platform ?? e.label);
  return TYPE_META[e.type].icon;
}

type TileState = "idle" | "seed" | "selected" | "alarm" | "muted";

const TILE_STATE: Record<TileState, string> = {
  seed: "border-mint bg-[rgba(197,253,218,.1)] text-mint shadow-bloom",
  selected: "border-mint-2 bg-plate-top text-mint",
  alarm: "border-[rgba(255,107,98,.55)] bg-[rgba(255,107,98,.07)] text-alarm",
  idle: "border-wire-hi bg-plate-hi text-ink-2",
  muted: "border-wire bg-plate text-ink-3",
};

/** TypeTile, but wearing the platform's mark when the result is an account. */
export function EntityTile({ entity, size = 24, state = "idle", className }: { entity: Entity; size?: number; state?: TileState; className?: string }) {
  const I = entityGlyph(entity);
  return (
    <span
      className={cn(
        "relative inline-flex flex-none items-center justify-center border transition-[box-shadow,border-color,background] duration-200",
        TILE_STATE[state],
        className
      )}
      style={{ width: size, height: size, borderRadius: Math.max(6, size * 0.27) }}
    >
      <I size={Math.round(size * 0.52)} weight={state === "seed" || state === "selected" ? "bold" : "regular"} />
    </span>
  );
}
