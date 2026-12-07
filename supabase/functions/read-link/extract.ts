// Pulls a product's name and description out of a store page's HTML, as plain
// text. Order of trust: the page's structured product data (JSON-LD), then the
// Open Graph and Twitter preview tags, then the plain meta description and title.

export type Extracted = { title: string | null; description: string | null };

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-",
  hellip: "...", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', trade: "", reg: "", copy: "",
  bull: "*", middot: "*", deg: " degrees", frac12: "1/2", frac14: "1/4", frac34: "3/4", times: "x",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    const v = NAMED[code.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** Strips tags, decodes entities, collapses whitespace and cuts to max characters. */
export function plain(s: unknown, max: number): string | null {
  if (typeof s !== "string") return null;
  let t = s
    .replace(/<\s*(br|\/p|\/li|\/div|\/h\d)\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, " ");
  t = decodeEntities(decodeEntities(t)) // some stores double-encode
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    // Same plain punctuation the named entities above turn into.
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  if (t.length > max) {
    const cut = t.slice(0, max - 3);
    const space = cut.lastIndexOf(" ");
    t = (space > max * 0.6 ? cut.slice(0, space) : cut) + "...";
  }
  return t;
}

function metaTags(html: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = new Map<string, string>();
    for (const a of m[1].matchAll(/([a-zA-Z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs.set(a[1].toLowerCase(), a[2] ?? a[3] ?? a[4] ?? "");
    }
    const key = (attrs.get("property") || attrs.get("name") || attrs.get("itemprop") || "").toLowerCase();
    const content = attrs.get("content");
    if (key && content && !out.has(key)) out.set(key, content);
  }
  return out;
}

function isProduct(node: Record<string, unknown>): boolean {
  const t = node["@type"];
  const types = Array.isArray(t) ? t : [t];
  return types.some((x) => typeof x === "string" && /^(Product|ProductGroup|IndividualProduct)$/i.test(x));
}

function findProduct(node: unknown, depth = 0): Record<string, unknown> | null {
  if (!node || typeof node !== "object" || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const x of node) {
      const f = findProduct(x, depth + 1);
      if (f) return f;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  if (isProduct(obj)) return obj;
  for (const k of ["@graph", "mainEntity", "itemListElement", "item"]) {
    const f = findProduct(obj[k], depth + 1);
    if (f) return f;
  }
  return null;
}

function jsonLdProduct(html: string): Record<string, unknown> | null {
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const found = findProduct(JSON.parse(m[1].trim()));
      if (found) return found;
    } catch {
      // Broken JSON-LD is common; skip it.
    }
  }
  return null;
}

export function extract(html: string): Extracted {
  const meta = metaTags(html);
  const product = jsonLdProduct(html);
  const titleTag = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];

  const title =
    plain(product?.name, 120) ??
    plain(meta.get("og:title"), 120) ??
    plain(meta.get("twitter:title"), 120) ??
    plain(titleTag, 120);
  const description =
    plain(product?.description, 2000) ??
    plain(meta.get("og:description"), 2000) ??
    plain(meta.get("twitter:description"), 2000) ??
    plain(meta.get("description"), 2000);
  return { title, description };
}
