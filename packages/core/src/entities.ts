const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** The character of a numeric reference; one outside Unicode is left as written. */
function character(code: number, written: string): string {
  return code <= 0x10ffff ? String.fromCodePoint(code) : written;
}

/** Decodes the XML entities and numeric character references in a text read from a website. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith('#x')) return character(Number.parseInt(k.slice(2), 16), m);
    if (k.startsWith('#')) return character(Number.parseInt(k.slice(1), 10), m);
    return NAMED[k] ?? m;
  });
}
