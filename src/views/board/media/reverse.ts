// Reverse image search. A picture with a public address can be searched for directly; a photo
// that only exists on this machine cannot, because Vantage never uploads files. For those, the
// search page opens and the person drops the photo there themselves.

export interface ReverseLink {
  label: string;
  url: string;
}

const q = encodeURIComponent;

/** Search engines that take a picture's public address in the link itself. */
export function reverseByUrl(imageUrl: string): ReverseLink[] {
  const u = q(imageUrl);
  return [
    { label: "Google Lens", url: `https://lens.google.com/uploadbyurl?url=${u}` },
    { label: "Yandex Images", url: `https://yandex.com/images/search?rpt=imageview&url=${u}` },
    { label: "Bing Visual Search", url: `https://www.bing.com/images/search?view=detailv2&iss=sbi&q=imgurl:${u}` },
    { label: "TinEye", url: `https://tineye.com/search?url=${u}` },
  ];
}

/** The same engines' upload pages, for a photo that is only on this machine. */
export function reverseUploadPages(): ReverseLink[] {
  return [
    { label: "Google Lens", url: "https://lens.google.com/" },
    { label: "Yandex Images", url: "https://yandex.com/images/search?rpt=imageview" },
    { label: "Bing Visual Search", url: "https://www.bing.com/visualsearch" },
    { label: "TinEye", url: "https://tineye.com/" },
  ];
}

/** A plain web address of a picture, if this text is one. */
export function publicImageUrl(v: string | undefined): string | undefined {
  if (!v) return undefined;
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    // a picture on this machine or the local network means nothing to a search engine
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(u.hostname)) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}
