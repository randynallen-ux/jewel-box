// Pure helpers: text, sorting, search, tag matching, piercing labels, shares.
// No DOM and no network, so tests/util.test.mjs can run them in Node.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
export const byName = (a, b) => collator.compare(a.name, b.name);

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Trims and collapses spaces, the way the database stores names and tags. */
export const cleanName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const tagKey = (s) => cleanName(s).toLowerCase();

/** Spoken list: "gold, hoops and earrings". */
export function listText(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/* ---------- search ---------- */

export const searchWords = (q) => tagKey(q).split(' ').filter(Boolean);

/** Every word must appear in the piece's name or one of its tags. */
export function matchesSearch(words, name, tagNames) {
  if (!words.length) return true;
  const hay = [String(name).toLowerCase(), ...tagNames.map((t) => String(t).toLowerCase())];
  return words.every((w) => hay.some((h) => h.includes(w)));
}

/* ---------- tags ---------- */

/**
 * Existing tags to offer as she types. `tags` carry a `count` (pieces using it).
 * Close variants count as matches both ways ("golden" offers "gold", "stud"
 * offers "studs"), so one tag doesn't split into several.
 * Returns { matches, exact, popular }: with nothing typed, the most-used tags.
 */
export function tagMatches(typed, tags, exclude = new Set(), limit = 8) {
  const q = tagKey(typed);
  const pool = tags.filter((t) => !exclude.has(t.id));
  const byUse = (a, b) => (b.count || 0) - (a.count || 0) || byName(a, b);
  // Nothing typed: every tag she has, A to Z, so any of them is one tap away.
  if (!q) return { matches: [...pool].sort(byName), exact: null, all: true };
  const exact = tags.find((t) => t.name.toLowerCase() === q) || null;
  const scored = [];
  for (const t of pool) {
    const n = t.name.toLowerCase();
    let s = -1;
    if (n === q) s = 0;
    else if (n.startsWith(q)) s = 1;
    else if (n.includes(q)) s = 2;
    else if (n.length >= 3 && q.includes(n)) s = 3;
    if (s >= 0) scored.push({ t, s });
  }
  scored.sort((a, b) => a.s - b.s || byUse(a.t, b.t));
  return { matches: scored.slice(0, limit).map((x) => x.t), exact, all: false };
}

/* ---------- piercings ---------- */

export const PLACES = ['Lobe', 'Helix', 'Tragus', 'Conch', 'Daith', 'Rook'];
const SIDE_ORDER = { left: 0, right: 1, other: 2 };
const placeRank = (p) => {
  const i = PLACES.findIndex((x) => x.toLowerCase() === p.place.toLowerCase());
  return i < 0 ? PLACES.length : i;
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Sorts piercings left ear, right ear, other, and names them. Repeats get
 * numbers in the order they were added: "Left lobe 1", "Left lobe 2", "Left helix".
 */
export function piercingLabels(piercings) {
  const sorted = [...piercings].sort((a, b) =>
    SIDE_ORDER[a.side] - SIDE_ORDER[b.side] || placeRank(a) - placeRank(b)
    || collator.compare(a.place, b.place) || String(a.created_at).localeCompare(String(b.created_at)));
  const key = (p) => `${p.side}|${p.place.toLowerCase()}`;
  const groups = new Map();
  for (const p of sorted) {
    if (!groups.has(key(p))) groups.set(key(p), []);
    groups.get(key(p)).push(p);
  }
  return sorted.map((p) => {
    const g = groups.get(key(p));
    const base = p.side === 'other' ? cap(p.place) : `${p.side === 'left' ? 'Left' : 'Right'} ${p.place.toLowerCase()}`;
    return { ...p, label: g.length > 1 ? `${base} ${g.indexOf(p) + 1}` : base };
  });
}

/* ---------- shares from Android ---------- */

export function firstUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[).,;:!?\]]+$/, '') : '';
}

/**
 * Turns what the Android share menu sends into a suggestion draft. Many apps
 * put the link inside the text and leave url empty.
 */
/**
 * A store page title as a piece's name. Shop titles end in the shop's name
 * ("Pearl Bracelet | Shop"), which goes. Any other bars become commas, because
 * VoiceOver reads a bar out loud: "Charm | Pendant | Gold plated | Pandora US"
 * becomes "Charm, Pendant, Gold plated".
 */
export function nameFromTitle(raw) {
  let name = cleanName(raw);
  const bare = name.replace(/\s+\|\s+[^|]{1,40}$/, '');
  if (bare) name = bare;
  name = name.split('|').map((part) => part.trim()).filter(Boolean).join(', ');
  if (name.length > 120) name = `${name.slice(0, 117).replace(/\s+\S*$/, '')}...`;
  return name;
}

export function shareToDraft({ title, text, url } = {}) {
  const link = (url && /^https?:\/\//i.test(url) ? url : '') || firstUrl(text) || firstUrl(title);
  let name = nameFromTitle(String(title || '').replace(/https?:\/\/\S+/gi, ''));
  if (!name) name = nameFromTitle(String(text || '').replace(/https?:\/\/\S+/gi, ''));
  return { name, link };
}

export const isHttpUrl = (s) => /^https?:\/\/[^\s]+\.[^\s]+/i.test(String(s || '').trim());
