import { useEffect, useRef, useState, type ImgHTMLAttributes } from "react";
import { fetchPicture } from "../engine/api";
import { cn } from "../lib/cn";

/*
 * Pictures from the open web (profile avatars) are never loaded by the webview directly:
 * that would skip the proxy and hand the user's address to every site. The engine fetches
 * them, and they are shown from blob: URLs, which is all the CSP allows.
 */

const MAX_ENTRIES = 400;
const RETRY_AFTER_MS = 30_000;

interface Entry {
  promise: Promise<string>;
  url?: string;
  failedAt?: number;
}

const cache = new Map<string, Entry>();

function isLocal(src: string): boolean {
  return src.startsWith("data:") || src.startsWith("blob:");
}

function load(src: string): Promise<string> {
  const hit = cache.get(src);
  if (hit && !(hit.failedAt && Date.now() - hit.failedAt > RETRY_AFTER_MS)) {
    // refresh its place in the LRU order
    cache.delete(src);
    cache.set(src, hit);
    return hit.promise;
  }
  const entry: Entry = {
    promise: fetchPicture(src).then(
      (blob) => {
        entry.url = URL.createObjectURL(blob);
        return entry.url;
      },
      (err: unknown) => {
        entry.failedAt = Date.now();
        throw err;
      }
    ),
  };
  cache.set(src, entry);
  trim();
  return entry.promise;
}

/**
 * Drop the least recently used pictures past the cap. One still on its way is kept: it has
 * no URL to revoke yet, and the one it gets on arrival would belong to nothing and never be freed.
 */
function trim() {
  for (const [key, old] of cache) {
    if (cache.size <= MAX_ENTRIES) return;
    if (!old.url && !old.failedAt) continue;
    cache.delete(key);
    // an <img> already showing it keeps its decoded pixels
    if (old.url) URL.revokeObjectURL(old.url);
  }
}

/** The local URL for a remote picture once the engine has it; null on failure. */
export function useRemoteImage(src: string | null | undefined): string | null | undefined {
  const local = src && isLocal(src) ? src : undefined;
  const [state, setState] = useState<{ src?: string; url: string | null | undefined }>({ url: local });
  useEffect(() => {
    if (!src || isLocal(src)) return;
    let live = true;
    const ready = cache.get(src)?.url;
    setState({ src, url: ready });
    if (ready) return;
    load(src).then(
      (url) => live && setState({ src, url }),
      () => live && setState({ src, url: null })
    );
    return () => {
      live = false;
    };
  }, [src]);
  if (!src) return null;
  if (local) return local;
  // ignore a result that belongs to the previous address
  return state.src === src ? state.url : cache.get(src)?.url;
}

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "onError"> & { src: string; onError?: () => void };

/**
 * An <img> for a remote picture. Until it arrives a blank box of the same size holds its place;
 * if it cannot be had, onError fires just as it would for a broken image.
 */
export function RemoteImg({ src, onError, className, style, alt = "", ...rest }: Props) {
  const url = useRemoteImage(src);
  const failed = url === null;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  // read through a ref: callers pass inline functions, and only a new failure should call it
  useEffect(() => {
    if (failed) onErrorRef.current?.();
  }, [failed, src]);
  if (!url) return <span aria-hidden className={cn("inline-block bg-plate-hi", className)} style={style} />;
  return <img {...rest} src={url} alt={alt} className={className} style={style} onError={() => onError?.()} draggable={false} />;
}
