// Brooke's Jewel Box. Built for VoiceOver first: every screen is a full page
// with one heading, focus moves to that heading when the screen changes, and
// every change is confirmed with a short spoken status.

import { db, isDemo } from './data.js';
import { LOGIN_DOMAIN } from './config.js';
import * as U from './util.js';
import { pushState, enablePush, syncPush, isStandalone, isIPhone } from './push.js';

const { esc, plural } = U;
const APP = "Brooke's Jewel Box";
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main');
const nav = $('#nav');

const S = {
  me: null,
  profiles: [],
  data: { pieces: [], tags: [], pieceTags: [], wish: [], suggestions: [], sets: [], setPieces: [], setSlots: [], piercings: [] },
  stack: [], // routes visited in this session, for Back
  memory: {}, // route -> data-key of the item that was opened from it
  cameBack: false,
  replacing: false,
  query: '', // collection search
  pickQuery: '', // search inside pickers
  tagTyped: {}, // tag field text, per piece or draft
  drafts: {}, // unsaved forms
  pform: { side: 'left', place: 'Lobe', other: '' }, // add-a-piercing form
  reading: new Set(), // wish items whose store page is being read
  readingDraft: null, // pending read for the suggestion form
  readDone: false,
  busy: false,
  lastHtml: '',
  installPrompt: null,
};

/* ============================ derived data ============================ */

let IX = {};
function reindex() {
  const d = S.data;
  const pieceById = new Map(d.pieces.map((p) => [p.id, p]));
  const tagById = new Map(d.tags.map((t) => [t.id, t]));
  const tagIdsOf = new Map();
  const tagCount = new Map();
  for (const pt of d.pieceTags) {
    if (!pieceById.has(pt.piece_id) || !tagById.has(pt.tag_id)) continue;
    if (!tagIdsOf.has(pt.piece_id)) tagIdsOf.set(pt.piece_id, []);
    tagIdsOf.get(pt.piece_id).push(pt.tag_id);
    tagCount.set(pt.tag_id, (tagCount.get(pt.tag_id) || 0) + 1);
  }
  const piercings = U.piercingLabels(d.piercings);
  IX = {
    pieceById, tagById, tagIdsOf, tagCount, piercings,
    piercingById: new Map(piercings.map((x) => [x.id, x])),
    setById: new Map(d.sets.map((s) => [s.id, s])),
    wishById: new Map(d.wish.map((w) => [w.id, w])),
  };
}

const isOwner = () => S.me?.role === 'owner';
const ownerName = () => S.profiles.find((p) => p.role === 'owner')?.display_name || 'Brooke';
const helperName = () => S.profiles.find((p) => p.role === 'helper')?.display_name || 'Randy';
const tagsOf = (pieceId) => (IX.tagIdsOf.get(pieceId) || []).map((id) => IX.tagById.get(id)).sort(U.byName);
const tagNames = (pieceId) => tagsOf(pieceId).map((t) => t.name);
const tagsWithCounts = () => S.data.tags.map((t) => ({ ...t, count: IX.tagCount.get(t.id) || 0 }));
const sortedPieces = () => [...S.data.pieces].sort(U.byName);
const newSuggestions = () => S.data.suggestions.filter((s) => s.status === 'new')
  .sort((a, b) => b.created_at.localeCompare(a.created_at));
const slotFor = (setId, piercingId) => S.data.setSlots.find((x) => x.set_id === setId && x.piercing_id === piercingId);
const slotsOfPieceInSet = (setId, pieceId) => S.data.setSlots
  .filter((x) => x.set_id === setId && x.piece_id === pieceId)
  .map((x) => IX.piercingById.get(x.piercing_id)).filter(Boolean)
  .sort((a, b) => IX.piercings.indexOf(a) - IX.piercings.indexOf(b));
const inSetOthers = (setId, pieceId) => S.data.setPieces.some((x) => x.set_id === setId && x.piece_id === pieceId);
const inSet = (setId, pieceId) => inSetOthers(setId, pieceId) || slotsOfPieceInSet(setId, pieceId).length > 0;

const matchText = (n) => (n === 1 ? '1 piece matches' : `${n} pieces match`);

function filteredPieces(q) {
  const words = U.searchWords(q);
  return sortedPieces().filter((p) => U.matchesSearch(words, p.name, tagNames(p.id)));
}

function setPieceCount(setId) {
  const ids = new Set();
  for (const x of S.data.setSlots) if (x.set_id === setId && IX.pieceById.has(x.piece_id) && IX.piercingById.has(x.piercing_id)) ids.add(x.piece_id);
  for (const x of S.data.setPieces) if (x.set_id === setId && IX.pieceById.has(x.piece_id)) ids.add(x.piece_id);
  return ids.size;
}

/** "Gold hoops in Left lobe 1 and Right lobe 1. Gold chain necklace." */
function setSummary(setId) {
  const parts = [];
  const seen = new Set();
  for (const x of IX.piercings) {
    const sl = slotFor(setId, x.id);
    const p = sl && IX.pieceById.get(sl.piece_id);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    parts.push(`${p.name} in ${U.listText(slotsOfPieceInSet(setId, p.id).map((y) => y.label))}`);
  }
  for (const x of S.data.setPieces) {
    const p = x.set_id === setId && IX.pieceById.get(x.piece_id);
    if (p && !seen.has(p.id)) { seen.add(p.id); parts.push(p.name); }
  }
  return parts;
}

function setsOfPiece(pieceId) {
  return [...S.data.sets].sort(U.byName).filter((s) => inSet(s.id, pieceId)).map((s) => ({
    set: s, slots: slotsOfPieceInSet(s.id, pieceId).map((x) => x.label),
  }));
}

/* ============================ speaking ============================ */

let sayTimer;
/** Polite status: read after whatever VoiceOver is saying, and shown as a toast. */
function say(msg, delay = 0) {
  const el = $('#status');
  clearTimeout(sayTimer);
  clearTimeout(el._hide);
  el.textContent = '';
  sayTimer = setTimeout(() => {
    el.textContent = msg;
    el.classList.add('show');
    el._hide = setTimeout(() => { el.classList.remove('show'); el.textContent = ''; }, 7000);
  }, 80 + delay);
}

function alertMsg(msg) {
  const el = $('#alert');
  el.textContent = '';
  clearTimeout(el._hide);
  setTimeout(() => { el.textContent = msg; }, 60);
  el._hide = setTimeout(() => { el.textContent = ''; }, 9000);
}
const clearAlert = () => { const el = $('#alert'); clearTimeout(el._hide); el.textContent = ''; };

const isNetworkMsg = (m) => /Failed to fetch|NetworkError|network|Load failed|Failed to send a request|fetch failed/i.test(m);
const isNetwork = (e) => isNetworkMsg(String(e?.message || e || ''));

function friendly(e) {
  const m = String(e?.message || e?.code || e || '');
  if (isNetworkMsg(m)) return `${APP} can't reach its server right now. Nothing was saved.`;
  if (/not_invited/.test(m)) return "That username isn't on the invite list.";
  if (/already_registered/.test(m)) return 'That username already has a login. Use Sign in instead.';
  if (/bad_username/.test(m)) return 'Usernames are 2 to 30 letters or numbers.';
  if (/weak_password|should be at least|Password should/i.test(m)) return 'Passwords need at least 8 characters.';
  if (/Invalid login credentials/i.test(m)) return 'That username or password is wrong.';
  if (/pair_limit/.test(m)) return 'A piece can fill two slots in one set, not more.';
  if (/in_slot/.test(m)) return 'That piece is already in a slot in this set.';
  if (/set_pieces_pkey/.test(m)) return 'That piece is already in this set.';
  if (/sets_owner_name/.test(m)) return 'You already have a set with that name.';
  if (/tag_too_long/.test(m)) return 'Tags can be up to 40 characters.';
  if (/empty_tag/.test(m)) return 'Type a tag first.';
  if (/already_decided/.test(m)) return 'That suggestion was already handled.';
  if (/push_denied/.test(m)) return 'Notifications are blocked for this app.';
  if (/demo_push/.test(m)) return 'Notifications work in the real app, not in this practice copy.';
  if (/no_owner/.test(m)) return `${ownerName()} hasn't made a login yet.`;
  if (/not_allowed|row-level security/i.test(m)) return "This login can't do that.";
  if (/not_found/.test(m)) return "That's gone. It may have been deleted.";
  if (/bad_name|bad_link|check constraint/i.test(m)) return 'That name or link is too long or empty.';
  return 'Something went wrong. Nothing was saved. Please try again.';
}

/* ============================ routes ============================ */

const home = () => (isOwner() ? 'collection' : 'sent');
const currentPath = () => decodeURIComponent(location.hash.slice(1)) || home();
const parts = (path) => path.split('/');

function sectionOf(route) {
  return ({
    piece: 'collection', 'add-piece': 'collection', set: 'sets', 'new-set': 'sets',
    wish: 'wish', 'add-wish': 'wish', buy: 'wish', tags: 'settings', tag: 'settings',
    piercings: 'settings', suggest: 'sent',
  })[route] || route;
}

function parentOf(path) {
  const p = parts(path);
  switch (p[0]) {
    case 'piece': return p.length > 2 ? `piece/${p[1]}` : 'collection';
    case 'add-piece': return 'collection';
    case 'buy': return `wish/${p[1]}`;
    case 'set': return p.length > 2 ? `set/${p[1]}` : 'sets';
    case 'new-set': return p[1] ? `piece/${p[1]}` : 'sets';
    case 'wish': return p.length > 2 ? `wish/${p[1]}` : 'wish';
    case 'add-wish': return 'wish';
    case 'tag': return 'tags';
    case 'tags': case 'piercings': return 'settings';
    case 'suggest': return 'sent';
    default: return home();
  }
}

function titleOf(path) {
  const p = parts(path);
  const piece = () => IX.pieceById.get(p[1])?.name || 'Piece';
  const set = () => IX.setById.get(p[1])?.name || 'Set';
  const wish = () => IX.wishById.get(p[1])?.name || 'Wish';
  switch (p[0]) {
    case 'collection': return 'Collection';
    case 'sets': return 'Sets';
    case 'suggestions': return 'Suggestions';
    case 'settings': return 'Settings';
    case 'sent': return 'Sent';
    case 'suggest': return 'Send a suggestion';
    case 'add-piece': return 'Add a piece';
    case 'add-wish': return 'Add to wish list';
    case 'new-set': return 'New set';
    case 'tags': return 'Tags';
    case 'piercings': return 'Piercings';
    case 'tag': return IX.tagById.get(p[1])?.name || 'Tag';
    case 'buy': return `Add ${wish()} to your collection`;
    case 'wish':
      if (!p[1]) return 'Wish list';
      return p[2] === 'edit' ? `Edit ${wish()}` : wish();
    case 'piece':
      if (p[2] === 'rename') return `Rename ${piece()}`;
      if (p[2] === 'sets') return `Add ${piece()} to a set`;
      return piece();
    case 'set':
      if (p[2] === 'rename') return `Rename ${set()}`;
      if (p[2] === 'add') return `Add to ${set()}`;
      if (p[2] === 'slot') return `Choose for ${IX.piercingById.get(p[3])?.label || 'slot'}`;
      return set();
    default: return APP;
  }
}

/** False for a page whose piece, set, wish or tag is gone (deleted, or bought). */
function routeExists(path) {
  const p = parts(path);
  const id = p[1];
  switch (p[0]) {
    case 'piece': return IX.pieceById.has(id);
    case 'set': return IX.setById.has(id) && (p[2] !== 'slot' || IX.piercingById.has(p[3]));
    case 'wish': return !id || IX.wishById.has(id);
    case 'buy': return IX.wishById.has(id);
    case 'tag': return IX.tagById.has(id);
    case 'new-set': return !id || IX.pieceById.has(id);
    default: return true;
  }
}

/** Where Back goes: the last page visited that still exists. -1 when none was. */
function backIndex() {
  for (let i = S.stack.length - 2; i >= 0; i--) if (routeExists(S.stack[i])) return i;
  return -1;
}

function parentThatExists(path) {
  let t = parentOf(path);
  for (let n = 0; n < 5 && !routeExists(t); n++) t = parentOf(t);
  return routeExists(t) ? t : home();
}

function backTarget() {
  const i = backIndex();
  return i >= 0 ? S.stack[i] : parentThatExists(currentPath());
}

function rememberFocus(key) {
  const k = key ?? document.activeElement?.closest?.('[data-key]')?.dataset.key;
  if (k) S.memory[currentPath()] = k;
}

function go(path, { replace = false, from } = {}) {
  if (!replace) rememberFocus(from);
  if (currentPath() === path && location.hash) { render({ nav: true }); return; }
  if (replace) {
    S.replacing = true;
    location.replace(`#${path}`);
  } else {
    location.hash = path;
  }
}

function back() {
  const i = backIndex();
  const steps = S.stack.length - 1 - i;
  if (i < 0) go(parentThatExists(currentPath()), { replace: true });
  else if (steps === 1) history.back();
  else { S.backSteps = steps; history.go(-steps); }
}

/** Goes back several pages at once, or straight to `fallback` when opened from a link. */
function backTo(steps, fallback) {
  if (S.stack.length > steps && S.stack[S.stack.length - 1 - steps] === fallback) {
    S.backSteps = steps;
    history.go(-steps);
  } else {
    go(fallback, { replace: true });
  }
}

const PICKERS = /^(set\/[^/]+\/(slot\/[^/]+|add)|piece\/[^/]+\/sets)$/;
const EDIT_FORMS = /^(wish\/[^/]+\/edit)$/;

function onRoute() {
  if (!S.me) return;
  const h = currentPath();
  const st = S.stack;
  if (S.backSteps) {
    st.length -= S.backSteps;
    S.backSteps = 0;
    if (st[st.length - 1] !== h) st.push(h);
    S.cameBack = true;
  } else if (S.replacing) {
    S.replacing = false;
    if (st.length) st[st.length - 1] = h; else st.push(h);
    S.cameBack = false;
  } else if (st.length > 1 && st[st.length - 2] === h) {
    st.pop();
    S.cameBack = true;
  } else if (st[st.length - 1] !== h) {
    st.push(h);
    S.cameBack = false;
  } else {
    S.cameBack = false;
  }
  if (!S.cameBack) {
    if (PICKERS.test(h)) S.pickQuery = '';
    if (EDIT_FORMS.test(h)) delete S.drafts[`wish-${parts(h)[1]}`];
  }
  clearAlert();
  render({ nav: true });
}

/* ============================ rendering ============================ */

function backButton() {
  return `<button type="button" class="back" data-act="back" data-key="back">Back to ${esc(titleOf(backTarget()))}</button>`;
}

function page(title, body, { backBtn = true } = {}) {
  return `${backBtn ? backButton() : ''}<h1 id="page-title" tabindex="-1">${esc(title)}</h1>${body}`;
}

const gone = (what = 'That') => page(`${what} isn't here`, `<p>It may have been deleted. <a href="#${home()}">Go to ${esc(titleOf(home()))}</a>.</p>`);

function renderNav() {
  const owner = isOwner();
  const section = sectionOf(parts(currentPath())[0]);
  const items = owner
    ? [['collection', 'Collection'], ['sets', 'Sets'], ['wish', 'Wish list'], ['suggestions', 'Suggestions'], ['settings', 'Settings']]
    : [['sent', 'Sent'], ['collection', 'Collection'], ['wish', 'Wish list'], ['settings', 'Settings']];
  const n = owner ? newSuggestions().length : 0;
  const html = `<ul>${items.map(([r, label]) => {
    const extra = r === 'suggestions' && n ? `<span class="sr">, </span><span class="badge">${n} new</span>` : '';
    return `<li><a href="#${r}" data-nav="${r}"${section === r ? ' aria-current="page"' : ''}>${label}${extra}</a></li>`;
  }).join('')}</ul>`;
  if (html !== nav._html) { nav.innerHTML = html; nav._html = html; }
  nav.hidden = false;
}

function view(path) {
  const p = parts(path);
  const owner = isOwner();
  const ownerOnly = (fn) => (owner ? fn() : gone('That page'));
  switch (p[0]) {
    case 'collection': return viewCollection();
    case 'piece':
      if (p[2] === 'rename') return ownerOnly(() => viewRename('piece', p[1]));
      if (p[2] === 'sets') return ownerOnly(() => viewPieceToSet(p[1]));
      return viewPiece(p[1]);
    case 'add-piece': return ownerOnly(() => viewAddPiece());
    case 'buy': return ownerOnly(() => viewAddPiece(p[1]));
    case 'sets': return ownerOnly(viewSets);
    case 'new-set': return ownerOnly(() => viewNewSet(p[1]));
    case 'set':
      if (!owner) return gone('That page');
      if (p[2] === 'rename') return viewRename('set', p[1]);
      if (p[2] === 'add') return viewSetAdd(p[1]);
      if (p[2] === 'slot') return viewSlot(p[1], p[3]);
      return viewSet(p[1]);
    case 'wish':
      if (!p[1]) return viewWish();
      if (p[2] === 'edit') return ownerOnly(() => viewWishForm(p[1]));
      return viewWishItem(p[1]);
    case 'add-wish': return ownerOnly(() => viewWishForm());
    case 'suggestions': return ownerOnly(viewSuggestions);
    case 'sent': return owner ? gone('That page') : viewSent();
    case 'suggest': return owner ? gone('That page') : viewSuggest();
    case 'settings': return viewSettings();
    case 'tags': return ownerOnly(viewTags);
    case 'tag': return ownerOnly(() => viewTag(p[1]));
    case 'piercings': return ownerOnly(viewPiercings);
    default: return gone('That page');
  }
}

function render({ nav: navigated = false, focus = null } = {}) {
  if (!S.me) return;
  renderNav();
  const path = currentPath();
  const keep = navigated ? null : (focus || document.activeElement?.closest?.('[data-key]')?.dataset.key);
  const html = view(path);
  main.innerHTML = html;
  S.lastHtml = html;
  document.title = `${titleOf(path)} - ${APP}`;
  if (navigated) {
    window.scrollTo(0, 0);
    const key = S.cameBack ? S.memory[path] : null;
    const el = key && main.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (el) { el.focus(); el.scrollIntoView({ block: 'center' }); }
    else $('#page-title')?.focus();
  } else if (keep) {
    const el = main.querySelector(`[data-key="${CSS.escape(keep)}"]`);
    if (el) el.focus({ preventScroll: true });
    else $('#page-title')?.focus({ preventScroll: true });
  }
}

/** After a background change: redraw only if something changed, and never under her fingers. */
function redraw() {
  if (!S.me) return;
  renderNav();
  const active = document.activeElement;
  if (active && main.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
  if (view(currentPath()) === S.lastHtml) return;
  render();
}

/* ---------- shared pieces of pages ---------- */

const linkOut = (href, text, key = 'store') =>
  `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" data-key="${key}">${esc(text)}</a>`;

function pieceRow(p) {
  const tags = tagNames(p.id);
  return `<li><a class="row" href="#piece/${p.id}" data-key="p-${p.id}"><span class="row-name">${esc(p.name)}</span>${tags.length ? `<span class="row-sub"><span class="sr">. </span>${esc(tags.join(', '))}</span>` : ''}</a></li>`;
}

function searchBox(id, input, value, label) {
  return `<form class="search" role="search" data-form="${input}">
    <label for="${id}">${esc(label)}</label>
    <input id="${id}" type="search" name="q" value="${esc(value)}" data-input="${input}" data-key="${id}"
      autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="search">
  </form>`;
}

function field({ id, label, name, value = '', type = 'text', hint = '', attrs = '', area = false }) {
  const describedBy = hint ? ` aria-describedby="${id}-hint"` : '';
  const control = area
    ? `<textarea id="${id}" name="${name}" rows="4"${describedBy} ${attrs}>${esc(value)}</textarea>`
    : `<input id="${id}" name="${name}" type="${type}" value="${esc(value)}"${describedBy} ${attrs}>`;
  return `<div class="field"><label for="${id}">${esc(label)}</label>${control}${hint ? `<p class="hint" id="${id}-hint">${esc(hint)}</p>` : ''}</div>`;
}

/* ---------- tag field: existing tags offered as buttons ---------- */

function draftTagIds(d) {
  const keys = new Set(d.tags.map(U.tagKey));
  return S.data.tags.filter((t) => keys.has(t.name.toLowerCase())).map((t) => t.id);
}

function tagEntryExclude(ctx) {
  const [kind, id] = ctx.split(':');
  return kind === 'p' ? (IX.tagIdsOf.get(id) || []) : draftTagIds(S.drafts[id]);
}

function tagMatchesHtml(ctx) {
  const typed = S.tagTyped[ctx] || '';
  const exclude = new Set(tagEntryExclude(ctx));
  const { matches, exact, all } = U.tagMatches(typed, tagsWithCounts(), exclude);
  const clean = U.cleanName(typed);
  // The full list is names only, so VoiceOver gets through it fast; a search
  // adds counts, which tell "stud" (1 piece) from "studs" (6).
  const chipText = (t) => (all ? esc(t.name) : `${esc(t.name)}, on ${plural(t.count, 'piece')}`);
  const items = matches.map((t) => `<li><button type="button" class="chip" data-act="pick-tag" data-name="${esc(t.name)}" data-key="tm-${t.id}">${chipText(t)}</button></li>`);
  let note = '';
  const [kind, id] = ctx.split(':');
  const inDraft = kind === 'd' && clean && S.drafts[id]?.tags.some((t) => U.tagKey(t) === U.tagKey(clean));
  if (clean && exact && exclude.has(exact.id)) note = `<p class="hint">${esc(exact.name)} is already on this piece.</p>`;
  else if (inDraft) note = `<p class="hint">${esc(clean)} is already on this piece.</p>`;
  else if (clean && !exact && clean.length <= 40 && items.length) {
    items.push(`<li><button type="button" class="chip chip-new" data-act="pick-tag" data-name="${esc(clean)}" data-key="tm-new">Add new tag ${esc(clean)}</button></li>`);
  }
  if (all && !items.length) {
    return S.data.tags.length
      ? '<p class="hint">Every tag you have is already on this piece.</p>'
      : '<p class="hint">Each tag you make shows up here as a button, so you only type it once.</p>';
  }
  if (!items.length) return note;
  const label = all ? 'Your tags' : 'Matching tags';
  return `<p class="hint" id="tm-label">${label}</p><ul class="chips" aria-labelledby="tm-label">${items.join('')}</ul>${note}`;
}

function tagEntry(ctx) {
  return `<div class="tag-entry" data-ctx="${ctx}">
    <label for="tag-input">Add a tag</label>
    <input id="tag-input" type="text" data-input="tag" data-key="tag-input" value="${esc(S.tagTyped[ctx] || '')}"
      autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done" maxlength="40"
      aria-describedby="tag-help">
    <button type="button" class="btn tag-add" id="tag-add" data-act="add-typed-tag" data-key="tag-add">${esc(addTagLabel(ctx))}</button>
    <p class="hint" id="tag-help">Tap one of your tags below, or type a new one and tap Add tag.</p>
    <div id="tag-matches">${tagMatchesHtml(ctx)}</div>
  </div>`;
}

/** The Add tag button names what it adds: "Add tag gold". */
function addTagLabel(ctx) {
  const name = typedTag(ctx);
  return name ? `Add tag ${name}` : 'Add tag';
}

/* ============================ owner and shared views ============================ */

function collectionResults() {
  const owner = isOwner();
  if (!S.data.pieces.length) {
    return `<p class="empty">${owner ? 'No pieces yet. Use Add piece to start your collection.' : `${esc(ownerName())} hasn't added any pieces yet.`}</p>`;
  }
  const list = filteredPieces(S.query);
  if (!list.length) return `<p class="empty">No pieces match ${esc(U.cleanName(S.query))}.</p>`;
  const count = U.searchWords(S.query).length ? matchText(list.length) : plural(list.length, 'piece');
  return `<p class="count">${count}</p><ul class="list">${list.map(pieceRow).join('')}</ul>`;
}

function viewCollection() {
  const owner = isOwner();
  // Her pieces come first, straight after the heading; adding and searching follow.
  return page(owner ? 'Collection' : `${ownerName()}'s collection`, `
    <div id="results">${collectionResults()}</div>
    ${owner ? '<button type="button" class="btn primary" data-act="go" data-to="add-piece" data-key="add-piece">Add piece</button>' : ''}
    ${searchBox('q', 'search', S.query, owner ? 'Search your collection' : `Search ${ownerName()}'s collection`)}`, { backBtn: false });
}

function viewPiece(id) {
  const p = IX.pieceById.get(id);
  if (!p) return gone('That piece');
  const owner = isOwner();
  const tags = tagsOf(id);
  const tagList = tags.length
    ? `<ul class="tags">${tags.map((t) => `<li><span class="tag-name">${esc(t.name)}</span>${owner ? `<button type="button" class="link-btn" data-act="untag" data-piece="${id}" data-tag="${t.id}" data-key="untag-${t.id}" aria-label="Remove tag ${esc(t.name)}">Remove</button>` : ''}</li>`).join('')}</ul>`
    : '<p class="empty">No tags yet.</p>';
  let sets = '';
  if (owner) {
    const in_ = setsOfPiece(id);
    sets = `<h2>Sets</h2>${in_.length
      ? `<ul class="list">${in_.map(({ set, slots }) => `<li><a class="row" href="#set/${set.id}" data-key="ps-${set.id}"><span class="row-name">${esc(set.name)}</span>${slots.length ? `<span class="row-sub"><span class="sr">, </span>in ${esc(U.listText(slots))}</span>` : ''}</a></li>`).join('')}</ul>`
      : '<p class="empty">Not in any set yet.</p>'}
      <button type="button" class="btn" data-act="go" data-to="piece/${id}/sets" data-key="to-sets">Add ${esc(p.name)} to a set</button>`;
  }
  const store = p.link || p.store_description
    ? `<h2>Store details</h2>${p.link ? `<p>${linkOut(p.link, `Store page for ${p.name}`)}</p>` : ''}${p.store_description ? `<p class="desc">${esc(p.store_description)}</p>` : ''}`
    : '';
  const change = owner ? `<h2>Change</h2><div class="actions">
      <button type="button" class="btn" data-act="go" data-to="piece/${id}/rename" data-key="rename">Rename ${esc(p.name)}</button>
      <button type="button" class="btn danger" data-act="delete-piece" data-id="${id}" data-key="delete">Delete ${esc(p.name)}</button></div>` : '';
  return page(p.name, `<h2>Tags</h2>${tagList}${owner ? tagEntry(`p:${id}`) : ''}${sets}${store}${change}`);
}

function viewAddPiece(wishId = null) {
  const w = wishId ? IX.wishById.get(wishId) : null;
  if (wishId && !w) return gone('That wish list item');
  const dk = wishId ? `buy-${wishId}` : 'new';
  const d = S.drafts[dk] || (S.drafts[dk] = { name: w ? w.name : '', tags: [] });
  const ctx = `d:${dk}`;
  const chosen = d.tags.length
    ? `<ul class="tags" aria-labelledby="chosen-label">${d.tags.map((t) => `<li><span class="tag-name">${esc(t)}</span><button type="button" class="link-btn" data-act="draft-untag" data-draft="${dk}" data-name="${esc(t)}" data-key="dut-${esc(U.tagKey(t))}" aria-label="Remove tag ${esc(t)}">Remove</button></li>`).join('')}</ul>`
    : '<p class="empty">No tags yet.</p>';
  return page(w ? `Add ${w.name} to your collection` : 'Add a piece', `
    ${w ? '<p>The store link and description come along. Add its tags yourself.</p>' : ''}
    <form class="stack" data-form="add-piece" data-draft="${dk}" data-wish="${wishId || ''}" novalidate>
      ${field({ id: 'name', label: 'Name', name: 'name', value: d.name, attrs: `data-input="draft" data-draft="${dk}" data-field="name" data-key="name" maxlength="120" autocomplete="off" enterkeyhint="next"` })}
      ${tagEntry(ctx)}
      <p class="label" id="chosen-label">Tags on this piece</p>
      ${chosen}
      <button type="submit" class="btn primary" data-key="save">${w ? 'Save to collection' : 'Save piece'}</button>
    </form>`);
}

function viewRename(kind, id) {
  const thing = kind === 'piece' ? IX.pieceById.get(id) : IX.setById.get(id);
  if (!thing) return gone(kind === 'piece' ? 'That piece' : 'That set');
  return page(`Rename ${thing.name}`, `
    <form class="stack" data-form="rename" data-kind="${kind}" data-id="${id}" novalidate>
      ${field({ id: 'rename', label: 'Name', name: 'name', value: thing.name, attrs: `maxlength="${kind === 'piece' ? 120 : 80}" autocomplete="off" data-key="rename-input"` })}
      <button type="submit" class="btn primary" data-key="save">Save name</button>
    </form>`);
}

function viewPieceToSet(id) {
  const p = IX.pieceById.get(id);
  if (!p) return gone('That piece');
  const sets = [...S.data.sets].sort(U.byName);
  const list = sets.length
    ? `<ul class="list">${sets.map((s) => {
      const has = inSet(s.id, id);
      return `<li><button type="button" class="row" data-act="piece-to-set" data-set="${s.id}" data-piece="${id}" data-key="pts-${s.id}"${has ? ` aria-disabled="true" data-why="${esc(p.name)} is already in ${esc(s.name)}."` : ''}><span class="row-name">${esc(s.name)}</span>${has ? '<span class="row-sub"><span class="sr">, </span>already has it</span>' : ''}</button></li>`;
    }).join('')}</ul>`
    : '<p class="empty">You have no sets yet.</p>';
  return page(`Add ${p.name} to a set`, `${list}<button type="button" class="btn" data-act="go" data-to="new-set/${id}" data-key="new-set">Make a new set with ${esc(p.name)}</button>`);
}

function viewSets() {
  const sets = [...S.data.sets].sort(U.byName);
  return page('Sets', `
    <button type="button" class="btn primary" data-act="go" data-to="new-set" data-key="new-set">New set</button>
    ${sets.length
    ? `<ul class="list">${sets.map((s) => `<li><a class="row" href="#set/${s.id}" data-key="s-${s.id}"><span class="row-name">${esc(s.name)}</span><span class="row-sub"><span class="sr">, </span>${plural(setPieceCount(s.id), 'piece')}</span></a></li>`).join('')}</ul>`
    : '<p class="empty">No sets yet. A set is a group of pieces you plan to wear together.</p>'}`, { backBtn: false });
}

function viewNewSet(pieceId = null) {
  const p = pieceId ? IX.pieceById.get(pieceId) : null;
  return page('New set', `
    ${p ? `<p>${esc(p.name)} goes in the new set.</p>` : ''}
    <form class="stack" data-form="new-set" data-piece="${p ? p.id : ''}" novalidate>
      ${field({ id: 'set-name', label: 'Set name', name: 'name', hint: 'For example, Friday dinner.', attrs: 'maxlength="80" autocomplete="off" data-key="set-name"' })}
      <button type="submit" class="btn primary" data-key="save">Make set</button>
    </form>`);
}

function viewSet(id) {
  const s = IX.setById.get(id);
  if (!s) return gone('That set');
  const hasSlots = IX.piercings.length > 0;
  const summary = setSummary(id);
  let slots = '';
  if (hasSlots) {
    slots = `<h2>Piercing slots</h2><ul class="list">${IX.piercings.map((x) => {
      const sl = slotFor(id, x.id);
      const p = sl && IX.pieceById.get(sl.piece_id);
      return `<li class="with-action"><a class="row" href="#set/${id}/slot/${x.id}" data-key="slot-${x.id}">${esc(x.label)}: ${p ? esc(p.name) : 'open'}</a>${p ? `<button type="button" class="link-btn" data-act="clear-slot" data-set="${id}" data-piercing="${x.id}" data-key="clear-${x.id}" aria-label="Clear ${esc(x.label)}">Clear</button>` : ''}</li>`;
    }).join('')}</ul>`;
  }
  const others = S.data.setPieces.filter((x) => x.set_id === id).map((x) => IX.pieceById.get(x.piece_id)).filter(Boolean).sort(U.byName);
  const othersHtml = others.length
    ? `<ul class="list">${others.map((p) => `<li class="with-action"><a class="row" href="#piece/${p.id}" data-key="sp-${p.id}">${esc(p.name)}</a><button type="button" class="link-btn" data-act="remove-from-set" data-set="${id}" data-piece="${p.id}" data-key="rm-${p.id}" aria-label="Remove ${esc(p.name)} from ${esc(s.name)}">Remove</button></li>`).join('')}</ul>`
    : `<p class="empty">${hasSlots ? 'No other pieces.' : 'No pieces yet.'}</p>`;
  return page(s.name, `
    <p class="summary">${summary.length ? `In this set: ${esc(summary.join('. '))}.` : 'Nothing in this set yet.'}</p>
    ${slots}
    <h2>${hasSlots ? 'Other pieces' : 'Pieces'}</h2>
    ${othersHtml}
    <button type="button" class="btn" data-act="go" data-to="set/${id}/add" data-key="add-to-set">Add a piece to ${esc(s.name)}</button>
    <h2>Change</h2>
    <div class="actions">
      <button type="button" class="btn" data-act="go" data-to="set/${id}/rename" data-key="rename">Rename ${esc(s.name)}</button>
      <button type="button" class="btn danger" data-act="delete-set" data-id="${id}" data-key="delete">Delete ${esc(s.name)}</button>
    </div>`);
}

function slotResults(setId, piercingId) {
  const x = IX.piercingById.get(piercingId);
  const list = filteredPieces(S.pickQuery);
  if (!list.length) return `<p class="empty">${S.data.pieces.length ? `No pieces match ${esc(U.cleanName(S.pickQuery))}.` : 'No pieces in your collection yet.'}</p>`;
  return `<ul class="list">${list.map((p) => {
    const where = slotsOfPieceInSet(setId, p.id);
    const here = where.some((y) => y.id === piercingId);
    const elsewhere = where.filter((y) => y.id !== piercingId);
    let sub = '';
    let disabled = '';
    if (here) {
      sub = `in ${x.label} now`;
      disabled = ` aria-disabled="true" data-why="${esc(p.name)} is already in ${esc(x.label)}."`;
    } else if (elsewhere.length >= 2) {
      sub = `already in ${U.listText(elsewhere.map((y) => y.label))}`;
      disabled = ` aria-disabled="true" data-why="${esc(p.name)} already fills two slots in this set."`;
    } else if (elsewhere.length) sub = `also in ${elsewhere[0].label}`;
    else if (inSetOthers(setId, p.id)) sub = 'in this set';
    return `<li><button type="button" class="row" data-act="fill-slot" data-set="${setId}" data-piercing="${piercingId}" data-piece="${p.id}" data-key="fill-${p.id}"${disabled}><span class="row-name">${esc(p.name)}</span>${sub ? `<span class="row-sub"><span class="sr">, </span>${esc(sub)}</span>` : ''}</button></li>`;
  }).join('')}</ul>`;
}

function viewSlot(setId, piercingId) {
  const s = IX.setById.get(setId);
  const x = IX.piercingById.get(piercingId);
  if (!s || !x) return gone('That slot');
  const sl = slotFor(setId, piercingId);
  const cur = sl && IX.pieceById.get(sl.piece_id);
  return page(`Choose for ${x.label}`, `
    <p>${esc(s.name)}. ${cur ? `Now: ${esc(cur.name)}.` : 'Now open.'}</p>
    ${cur ? `<button type="button" class="btn" data-act="clear-slot" data-set="${setId}" data-piercing="${piercingId}" data-back="1" data-key="leave-open">Leave ${esc(x.label)} open</button>` : ''}
    ${searchBox('pq', 'pick', S.pickQuery, 'Search your collection')}
    <div id="pick-results">${slotResults(setId, piercingId)}</div>`);
}

function setAddResults(setId) {
  const s = IX.setById.get(setId);
  const list = filteredPieces(S.pickQuery);
  if (!list.length) return `<p class="empty">${S.data.pieces.length ? `No pieces match ${esc(U.cleanName(S.pickQuery))}.` : 'No pieces in your collection yet.'}</p>`;
  return `<ul class="list">${list.map((p) => {
    const has = inSet(setId, p.id);
    return `<li><button type="button" class="row" data-act="add-to-set" data-set="${setId}" data-piece="${p.id}" data-key="add-${p.id}"${has ? ` aria-disabled="true" data-why="${esc(p.name)} is already in ${esc(s.name)}."` : ''}><span class="row-name">${esc(p.name)}</span>${has ? '<span class="row-sub"><span class="sr">, </span>already in this set</span>' : ''}</button></li>`;
  }).join('')}</ul>`;
}

function viewSetAdd(setId) {
  const s = IX.setById.get(setId);
  if (!s) return gone('That set');
  return page(`Add to ${s.name}`, `
    <p>Tap pieces to add them one at a time. ${IX.piercings.length ? 'Earrings for your piercings go in the slots on the set page.' : ''}</p>
    <button type="button" class="btn" data-act="back" data-key="done">Done adding</button>
    ${searchBox('pq', 'pick', S.pickQuery, 'Search your collection')}
    <div id="pick-results">${setAddResults(setId)}</div>`);
}

function viewWish() {
  const owner = isOwner();
  const list = [...S.data.wish].sort(U.byName);
  return page(owner ? 'Wish list' : `${ownerName()}'s wish list`, `
    ${owner ? '<button type="button" class="btn primary" data-act="go" data-to="add-wish" data-key="add-wish">Add to wish list</button>' : ''}
    ${list.length
    ? `<ul class="list">${list.map((w) => `<li><a class="row" href="#wish/${w.id}" data-key="w-${w.id}"><span class="row-name">${esc(w.name)}</span>${w.from_suggestion ? `<span class="row-sub"><span class="sr">. </span>Suggested by ${esc(helperName())}</span>` : ''}</a></li>`).join('')}</ul>`
    : `<p class="empty">${owner ? 'Nothing on your wish list yet.' : `Nothing on ${esc(ownerName())}'s wish list yet.`}</p>`}`, { backBtn: false });
}

function viewWishItem(id) {
  const w = IX.wishById.get(id);
  if (!w) return gone('That wish list item');
  const owner = isOwner();
  return page(w.name, `
    ${w.note ? `<p><span class="label-inline">${esc(helperName())}'s note:</span> ${esc(w.note)}</p>` : ''}
    ${w.link ? `<p>${linkOut(w.link, `Store page for ${w.name}`)}</p>` : ''}
    ${w.description ? `<h2>Store description</h2><p class="desc">${esc(w.description)}</p>` : ''}
    ${S.reading.has(id) ? '<p class="hint">Looking for the store description.</p>' : ''}
    ${owner ? `<h2>Change</h2><div class="actions">
      <button type="button" class="btn primary" data-act="go" data-to="buy/${id}" data-key="buy">I bought ${esc(w.name)}</button>
      <button type="button" class="btn" data-act="go" data-to="wish/${id}/edit" data-key="edit">Edit ${esc(w.name)}</button>
      <button type="button" class="btn danger" data-act="delete-wish" data-id="${id}" data-key="delete">Delete ${esc(w.name)}</button></div>` : ''}`);
}

function viewWishForm(id = null) {
  const w = id ? IX.wishById.get(id) : null;
  if (id && !w) return gone('That wish list item');
  const dk = id ? `wish-${id}` : 'wish-new';
  const d = S.drafts[dk] || (S.drafts[dk] = { name: w?.name || '', link: w?.link || '', description: w?.description || '' });
  const attrs = (f, extra = '') => `data-input="draft" data-draft="${dk}" data-field="${f}" data-key="wf-${f}" ${extra}`;
  return page(w ? `Edit ${w.name}` : 'Add to wish list', `
    <form class="stack" data-form="wish" data-id="${id || ''}" data-draft="${dk}" novalidate>
      ${field({ id: 'wf-name', label: 'Name', name: 'name', value: d.name, attrs: attrs('name', 'maxlength="120" autocomplete="off"') })}
      ${field({ id: 'wf-link', label: 'Link, optional', name: 'link', type: 'url', value: d.link, hint: 'A store page, if you have one.', attrs: attrs('link', 'inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="2000"') })}
      ${field({ id: 'wf-desc', label: 'Description, optional', name: 'description', value: d.description, area: true, hint: 'Leave it empty and the app tries to read it from the store page.', attrs: attrs('description', 'maxlength="2000"') })}
      <button type="submit" class="btn primary" data-key="save">${w ? 'Save changes' : 'Save to wish list'}</button>
    </form>`);
}

function fmtWhen(iso) {
  const d = new Date(iso);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
}

function viewSuggestions() {
  const list = newSuggestions();
  const who = helperName();
  return page('Suggestions', list.length ? list.map((s) => `
    <article class="card" aria-labelledby="sg-${s.id}">
      <h2 id="sg-${s.id}" tabindex="-1" data-key="sg-${s.id}">${esc(s.name)}</h2>
      <p class="meta">From ${esc(who)}, ${fmtWhen(s.created_at)}.</p>
      ${s.note ? `<p><span class="label-inline">${esc(who)}'s note:</span> ${esc(s.note)}</p>` : ''}
      ${s.description ? `<p class="desc"><span class="label-inline">Store description:</span> ${esc(s.description)}</p>` : ''}
      ${s.link ? `<p>${linkOut(s.link, `Store page for ${s.name}`, `sl-${s.id}`)}</p>` : ''}
      <div class="actions">
        <button type="button" class="btn primary" data-act="accept" data-id="${s.id}" data-key="acc-${s.id}">Add ${esc(s.name)} to wish list</button>
        <button type="button" class="btn" data-act="dismiss" data-id="${s.id}" data-key="dis-${s.id}">Dismiss ${esc(s.name)}</button>
      </div>
    </article>`).join('') : `<p class="empty">No new suggestions. When ${esc(who)} sends one, it shows up here.</p>`, { backBtn: false });
}

function viewTags() {
  const tags = tagsWithCounts().sort(U.byName);
  return page('Tags', tags.length
    ? `<p>Open a tag to rename it or delete it.</p><ul class="list">${tags.map((t) => `<li><a class="row" href="#tag/${t.id}" data-key="t-${t.id}"><span class="row-name">${esc(t.name)}</span><span class="row-sub"><span class="sr">, </span>on ${plural(t.count, 'piece')}</span></a></li>`).join('')}</ul>`
    : '<p class="empty">No tags yet. They show up here once you add them to pieces.</p>');
}

function viewTag(id) {
  const t = IX.tagById.get(id);
  if (!t) return gone('That tag');
  const n = IX.tagCount.get(id) || 0;
  return page(t.name, `
    <p>On ${plural(n, 'piece')}.</p>
    <form class="stack" data-form="rename-tag" data-id="${id}" novalidate>
      ${field({ id: 'tag-name', label: `New name for ${t.name}`, name: 'name', value: t.name, hint: 'If you choose a name you already use, the two tags become one.', attrs: 'maxlength="40" autocomplete="off" autocapitalize="none" data-key="tag-name"' })}
      <button type="submit" class="btn primary" data-key="save">Rename ${esc(t.name)}</button>
    </form>
    <h2>Delete</h2>
    <button type="button" class="btn danger" data-act="delete-tag" data-id="${id}" data-key="delete">Delete ${esc(t.name)} from every piece</button>`);
}

function viewPiercings() {
  const f = S.pform;
  const radio = (name, value, label, checked) =>
    `<label class="choice"><input type="radio" name="${name}" value="${esc(value)}" data-input="pform" data-field="${name}"${checked ? ' checked' : ''}> ${esc(label)}</label>`;
  const list = IX.piercings.length
    ? `<ul class="list">${IX.piercings.map((x) => `<li class="with-action"><span class="row row-static">${esc(x.label)}</span><button type="button" class="link-btn" data-act="delete-piercing" data-id="${x.id}" data-key="rmp-${x.id}" aria-label="Remove ${esc(x.label)}">Remove</button></li>`).join('')}</ul>`
    : '<p class="empty">No piercings set up.</p>';
  return page('Piercings', `
    <p>Piercings add slots to your sets, one piece per slot. If you leave this empty, sets work without slots.</p>
    ${list}
    <h2>Add a piercing</h2>
    <form class="stack" data-form="add-piercing" novalidate>
      <fieldset><legend>Which ear</legend>
        ${radio('side', 'left', 'Left ear', f.side === 'left')}
        ${radio('side', 'right', 'Right ear', f.side === 'right')}
        ${radio('side', 'other', 'Not an ear', f.side === 'other')}
      </fieldset>
      <fieldset><legend>Where</legend>
        ${U.PLACES.map((pl) => radio('place', pl, pl, f.place === pl)).join('')}
        ${radio('place', 'typed', 'Something else', f.place === 'typed')}
      </fieldset>
      ${field({ id: 'place-other', label: 'Name it, for something else or not an ear', name: 'other', value: f.other, hint: 'For example, forward helix or nose.', attrs: 'maxlength="40" autocomplete="off" data-input="pform" data-field="other" data-key="place-other"' })}
      <button type="submit" class="btn primary" data-key="add-piercing">Add piercing</button>
    </form>`);
}

function notificationsHtml() {
  const who = helperName();
  if (isDemo) return '<p>Notifications work in the real app, not in this practice copy.</p>';
  const state = pushState();
  if (state === 'unsupported') {
    return isIPhone() && !isStandalone()
      ? `<p>Notifications only work when you open ${APP} from your Home Screen. In Safari, open the Share menu, then choose Add to Home Screen. Then open the app from there and come back to Settings.</p>`
      : "<p>This browser can't show notifications.</p>";
  }
  if (state === 'granted') return `<p>Notifications are on. You'll get one each time ${esc(who)} sends a suggestion.</p>`;
  if (state === 'denied') return `<p>Notifications are turned off for ${APP}. To turn them on, open the Settings app, then Notifications, then ${APP}.</p>`;
  return `<p>Get a notification each time ${esc(who)} sends a suggestion.</p>
    <button type="button" class="btn primary" data-act="enable-push" data-key="enable-push">Turn on notifications</button>`;
}

function passwordForm(form, label, button) {
  return `<form class="stack" data-form="${form}" novalidate>
    ${field({ id: `${form}-pw`, label, name: 'pw', type: 'password', hint: 'At least 8 characters.', attrs: `autocomplete="new-password" minlength="8" maxlength="72" data-key="${form}-pw"` })}
    <button type="submit" class="btn" data-key="${form}-save">${esc(button)}</button>
  </form>`;
}

function viewSettings() {
  const owner = isOwner();
  const practice = isDemo ? `<h2>Practice copy</h2>
    <p>Nothing here is saved online.</p>
    <div class="actions">
      <button type="button" class="btn" data-act="switch-role" data-key="switch-role">Switch to ${owner ? `${helperName()}'s` : `${ownerName()}'s`} view</button>
      <button type="button" class="btn" data-act="reset-demo" data-key="reset-demo">Start the practice copy over</button>
    </div>` : '';
  if (owner) {
    const n = IX.piercings.length;
    return page('Settings', `
      <ul class="list">
        <li><a class="row" href="#tags" data-key="tags"><span class="row-name">Tags</span><span class="row-sub"><span class="sr">, </span>${plural(S.data.tags.length, 'tag')}</span></a></li>
        <li><a class="row" href="#piercings" data-key="piercings"><span class="row-name">Piercings</span><span class="row-sub"><span class="sr">, </span>${n ? plural(n, 'piercing') : 'none set up'}</span></a></li>
      </ul>
      <h2>Notifications</h2>
      ${notificationsHtml()}
      <h2>Your password</h2>
      ${passwordForm('my-password', 'New password', 'Change my password')}
      <h2>Sign out</h2>
      <button type="button" class="btn" data-act="sign-out" data-key="sign-out">Sign out of ${APP}</button>
      ${practice}`, { backBtn: false });
  }
  let install;
  if (isStandalone()) install = `<p>Installed. ${APP} shows up when you tap Share in other apps.</p>`;
  else if (S.installPrompt) install = `<p>Install it so it shows up when you tap Share in other apps.</p><button type="button" class="btn" data-act="install" data-key="install">Install ${APP}</button>`;
  else install = `<p>In Chrome, open the menu, then choose Add to Home screen or Install app. After that, ${APP} shows up when you tap Share in other apps.</p>`;
  return page('Settings', `
    <h2>${esc(ownerName())}'s password</h2>
    <p>Usernames have no email, so a forgotten password is reset here.</p>
    ${passwordForm('owner-password', `New password for ${ownerName()}`, `Set ${ownerName()}'s password`)}
    <h2>Your password</h2>
    ${passwordForm('my-password', 'New password', 'Change my password')}
    <h2>Share menu</h2>
    ${install}
    <h2>Sign out</h2>
    <button type="button" class="btn" data-act="sign-out" data-key="sign-out">Sign out of ${APP}</button>
    ${practice}`, { backBtn: false });
}

/* ============================ Randy's views ============================ */

const STATUS = { new: 'Waiting', added: 'Added to the wish list', dismissed: 'Dismissed' };

function viewSent() {
  const list = [...S.data.suggestions].sort((a, b) => b.created_at.localeCompare(a.created_at));
  return page('Sent', `
    <button type="button" class="btn primary" data-act="go" data-to="suggest" data-key="suggest">Suggest something</button>
    ${list.length
    ? `<ul class="list">${list.map((s) => `<li class="sent"><p class="row-name">${esc(s.name)}</p>
        <p class="row-sub"><span class="status status-${s.status}">${STATUS[s.status]}</span>. Sent ${fmtWhen(s.created_at)}.</p>
        ${s.note ? `<p class="row-sub">Note: ${esc(s.note)}</p>` : ''}</li>`).join('')}</ul>`
    : `<p class="empty">Nothing sent yet. Share a store page to ${APP} from any app, or use Suggest something.</p>`}`, { backBtn: false });
}

function descPreview() {
  const d = S.drafts.suggest;
  if (S.readingDraft) return '<p class="hint">Reading the store page.</p>';
  if (d?.description) return `<p class="label">Store description found</p><p class="desc">${esc(d.description)}</p>`;
  if (S.readDone && d?.link) {
    return `<p class="hint">No description came from this store's page, so ${esc(ownerName())} will only hear the name. Describe the piece in your note so she knows what it looks like.</p>`;
  }
  return '';
}

function viewSuggest() {
  const d = S.drafts.suggest || (S.drafts.suggest = { name: '', link: '', note: '', description: '' });
  const attrs = (f, extra = '') => `data-input="draft" data-draft="suggest" data-field="${f}" data-key="sg-${f}" ${extra}`;
  return page('Send a suggestion', `
    <form class="stack" data-form="suggest" novalidate>
      ${field({ id: 'sg-name', label: 'Name', name: 'name', value: d.name, attrs: attrs('name', 'maxlength="120" autocomplete="off"') })}
      ${field({ id: 'sg-link', label: 'Link, optional', name: 'link', type: 'url', value: d.link, attrs: attrs('link', 'inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="2000"') })}
      ${field({ id: 'sg-note', label: `Note for ${ownerName()}, optional`, name: 'note', value: d.note, area: true, attrs: attrs('note', 'maxlength="500"') })}
      <div id="desc-preview" aria-live="polite">${descPreview()}</div>
      <button type="submit" class="btn primary" data-key="send">Send to ${esc(ownerName())}</button>
    </form>`);
}

/* ============================ login and offline ============================ */

function showLogin(msg = '') {
  S.me = null;
  nav.hidden = true;
  nav.innerHTML = '';
  nav._html = '';
  document.title = APP;
  main.innerHTML = `<h1 id="page-title" tabindex="-1">${APP}</h1>
    <p>${isDemo ? "Practice copy: any username and password work. Sign in as randy to see Randy's side." : 'Sign in with your username and password.'}</p>
    <form class="stack" data-form="login" novalidate>
      ${field({ id: 'login-user', label: 'Username', name: 'login', attrs: 'autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required' })}
      ${field({ id: 'login-pw', label: 'Password', name: 'password', type: 'password', attrs: 'autocomplete="current-password" minlength="8" required' })}
      <p id="login-msg" class="error" role="alert">${esc(msg)}</p>
      <button class="btn primary" type="submit" value="in">Sign in</button>
      <button class="btn" type="submit" value="up">First time? Create my login</button>
    </form>`;
}

function showUnreachable() {
  nav.hidden = !S.me;
  main.innerHTML = `<h1 id="page-title" tabindex="-1">${APP} can't reach its server right now.</h1>
    <p>Check the internet connection, then try again.</p>
    <button type="button" class="btn primary" data-act="retry" data-key="retry">Try again</button>`;
  $('#page-title').focus();
}

function loginToEmail(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s.includes('@')) return s;
  if (!/^[a-z0-9._-]{2,30}$/.test(s)) throw new Error('bad_username');
  return `${s}@${LOGIN_DOMAIN}`;
}

/* ============================ data refresh ============================ */

async function refresh() {
  S.data = await db.loadAll(isOwner());
  reindex();
}

let refreshTimer;
let knownNew = new Set();
function softRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    try {
      await refresh();
      if (isOwner()) {
        const fresh = newSuggestions().filter((s) => !knownNew.has(s.id));
        if (fresh.length === 1) say(`New suggestion from ${helperName()}: ${fresh[0].name}`);
        else if (fresh.length > 1) say(`${fresh.length} new suggestions from ${helperName()}`);
      }
      knownNew = new Set(newSuggestions().map((s) => s.id));
      redraw();
    } catch (e) { console.warn('refresh failed', e); }
  }, 400);
}

/** After her own change: reload, then draw with focus where it should go. */
async function reloadAndDraw(focus) {
  await refresh();
  knownNew = new Set(newSuggestions().map((s) => s.id));
  render({ focus });
}

/* ============================ actions ============================ */

/** focus: the data-key to land on afterwards; the tag box unless she's working down the list. */
async function pickTag(ctx, name, focus = 'tag-input') {
  clearTimeout(timers.tag);
  const [kind, id] = ctx.split(':');
  const clean = U.cleanName(name);
  if (!clean) { alertMsg('Type a tag first.'); return; }
  if (clean.length > 40) { alertMsg('Tags can be up to 40 characters.'); return; }
  const existing = S.data.tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  const label = existing ? existing.name : clean;
  const already = kind === 'p'
    ? existing && (IX.tagIdsOf.get(id) || []).includes(existing.id)
    : S.drafts[id].tags.some((t) => U.tagKey(t) === U.tagKey(label));
  if (already) { say(`${label} is already on this piece`); return; }
  if (kind === 'p') {
    await db.addTag(id, label);
    S.tagTyped[ctx] = '';
    await reloadAndDraw(focus);
  } else {
    const d = S.drafts[id];
    if (!d.tags.some((t) => U.tagKey(t) === U.tagKey(label))) d.tags.push(label);
    S.tagTyped[ctx] = '';
    render({ focus });
  }
  say(`Added tag ${label}`);
}

function typedTag(ctx) {
  const typed = U.cleanName(S.tagTyped[ctx] || '');
  if (!typed) return null;
  const exact = S.data.tags.find((t) => t.name.toLowerCase() === typed.toLowerCase());
  return exact ? exact.name : typed;
}

/**
 * Enter or Save with a tag still typed: an existing tag, or a new one nothing is
 * close to, goes straight on. When close tags exist she chooses, so "stud"
 * doesn't quietly start a second "studs". Returns the close names, or [] to add.
 */
function closeTagsFor(ctx, name) {
  if (S.data.tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) return [];
  const exclude = new Set(tagEntryExclude(ctx));
  return U.tagMatches(name, tagsWithCounts(), exclude).matches.map((t) => t.name);
}
/**
 * Enter or the Add tag button: add what's typed, unless close tags need a choice.
 * Call it inside run(), which ignores a second run() started from within.
 */
function addTypedTag(ctx) {
  clearTimeout(timers.tag);
  const name = typedTag(ctx);
  if (!name) { alertMsg('Type a tag first.'); $('#tag-input')?.focus(); return undefined; }
  const close = closeTagsFor(ctx, name);
  if (close.length) { say(closeTagsMsg(name, close)); return undefined; }
  return pickTag(ctx, name);
}
const closeTagsMsg = (name, close) => `No tag named ${name} yet. Close tags below: ${U.listText(close)}. Or tap Add new tag ${name}.`;

const ACTIONS = {
  back: () => back(),
  // A button that opens another page (Add piece, New set, Edit...).
  go: (el) => go(el.dataset.to, { from: el.dataset.key }),
  async retry() { if (S.me) { await refresh(); render({ nav: true }); } else { await boot(); } },
  'pick-tag'(el) {
    const ctx = el.closest('.tag-entry').dataset.ctx;
    // Tapping down the full list: land on the next tag, so several go on in a row.
    let focus = 'tag-input';
    if (!U.cleanName(S.tagTyped[ctx] || '')) {
      const chips = [...el.closest('.chips').querySelectorAll('button')];
      const i = chips.indexOf(el);
      const next = chips[i + 1] || chips[i - 1];
      if (next) focus = next.dataset.key;
    }
    return pickTag(ctx, el.dataset.name, focus);
  },
  'add-typed-tag': (el) => addTypedTag(el.closest('.tag-entry').dataset.ctx),
  async untag(el) {
    const t = IX.tagById.get(el.dataset.tag);
    const tags = tagsOf(el.dataset.piece);
    const next = tags[tags.findIndex((x) => x.id === el.dataset.tag) + 1];
    await db.removeTag(el.dataset.piece, el.dataset.tag);
    await reloadAndDraw(next ? `untag-${next.id}` : 'tag-input');
    say(`Removed tag ${t?.name || ''}`);
  },
  'draft-untag'(el) {
    const d = S.drafts[el.dataset.draft];
    d.tags = d.tags.filter((t) => t !== el.dataset.name);
    render({ focus: 'tag-input' });
    say(`Removed tag ${el.dataset.name}`);
  },
  async 'delete-piece'(el) {
    const p = IX.pieceById.get(el.dataset.id);
    if (!p || !window.confirm(`Delete ${p.name}? It also leaves every set. This can't be undone.`)) return;
    await db.deletePiece(p.id);
    await refresh();
    back();
    say(`Deleted ${p.name}`, 400);
  },
  async 'piece-to-set'(el) {
    const p = IX.pieceById.get(el.dataset.piece);
    const s = IX.setById.get(el.dataset.set);
    await db.addToSet(s.id, p.id);
    await refresh();
    back();
    say(`Added ${p.name} to ${s.name}`, 400);
  },
  async 'add-to-set'(el) {
    const p = IX.pieceById.get(el.dataset.piece);
    const s = IX.setById.get(el.dataset.set);
    await db.addToSet(s.id, p.id);
    await reloadAndDraw(el.dataset.key);
    say(`Added ${p.name} to ${s.name}`);
  },
  async 'remove-from-set'(el) {
    const p = IX.pieceById.get(el.dataset.piece);
    const s = IX.setById.get(el.dataset.set);
    await db.removeFromSet(s.id, p.id);
    await reloadAndDraw('add-to-set');
    say(`Removed ${p.name} from ${s.name}`);
  },
  async 'fill-slot'(el) {
    const p = IX.pieceById.get(el.dataset.piece);
    const x = IX.piercingById.get(el.dataset.piercing);
    await db.fillSlot(el.dataset.set, x.id, p.id);
    await refresh();
    back();
    say(`${p.name} in ${x.label}`, 400);
  },
  async 'clear-slot'(el) {
    const x = IX.piercingById.get(el.dataset.piercing);
    await db.clearSlot(el.dataset.set, x.id);
    if (el.dataset.back) {
      await refresh();
      back();
      say(`${x.label} is open`, 400);
    } else {
      await reloadAndDraw(`slot-${x.id}`);
      say(`${x.label} is open`);
    }
  },
  async 'delete-set'(el) {
    const s = IX.setById.get(el.dataset.id);
    if (!s || !window.confirm(`Delete the set ${s.name}? The pieces stay in your collection.`)) return;
    await db.deleteSet(s.id);
    await refresh();
    back();
    say(`Deleted ${s.name}`, 400);
  },
  async 'delete-wish'(el) {
    const w = IX.wishById.get(el.dataset.id);
    if (!w || !window.confirm(`Delete ${w.name} from your wish list?`)) return;
    await db.deleteWish(w.id);
    await refresh();
    back();
    say(`Deleted ${w.name}`, 400);
  },
  async accept(el) {
    const s = S.data.suggestions.find((x) => x.id === el.dataset.id);
    const list = newSuggestions();
    const next = list[list.findIndex((x) => x.id === s.id) + 1] || list[list.findIndex((x) => x.id === s.id) - 1];
    await db.acceptSuggestion(s.id);
    await reloadAndDraw(next ? `sg-${next.id}` : 'none');
    if (!next) $('#page-title')?.focus();
    say(`Added ${s.name} to your wish list`);
  },
  async dismiss(el) {
    const s = S.data.suggestions.find((x) => x.id === el.dataset.id);
    const list = newSuggestions();
    const next = list[list.findIndex((x) => x.id === s.id) + 1] || list[list.findIndex((x) => x.id === s.id) - 1];
    await db.dismissSuggestion(s.id);
    await reloadAndDraw(next ? `sg-${next.id}` : 'none');
    if (!next) $('#page-title')?.focus();
    say(`Dismissed ${s.name}`);
  },
  async 'delete-tag'(el) {
    const t = IX.tagById.get(el.dataset.id);
    const n = IX.tagCount.get(t.id) || 0;
    if (!window.confirm(`Delete the tag ${t.name}? It comes off ${plural(n, 'piece')}.`)) return;
    await db.deleteTag(t.id);
    await refresh();
    back();
    say(`Deleted the tag ${t.name}`, 400);
  },
  async 'delete-piercing'(el) {
    const x = IX.piercingById.get(el.dataset.id);
    const used = new Set(S.data.setSlots.filter((s) => s.piercing_id === x.id).map((s) => s.set_id)).size;
    const msg = used ? `Remove ${x.label}? It's used in ${plural(used, 'set')}, and those slots will be cleared.` : `Remove ${x.label}?`;
    if (!window.confirm(msg)) return;
    await db.deletePiercing(x.id);
    await reloadAndDraw('add-piercing');
    say(`Removed ${x.label}`);
  },
  'enable-push'() {
    // Straight from the tap: iPhone only asks permission from one.
    return enablePush(db).then(() => { render({ focus: 'none' }); $('#page-title')?.focus(); say('Notifications are on'); });
  },
  async 'sign-out'() {
    await db.signOut();
    S.stack = [];
    S.drafts = {};
    history.replaceState(null, '', location.pathname + location.search);
    showLogin();
    $('#page-title').focus();
    say('Signed out');
  },
  async 'switch-role'() {
    await db.switchRole();
    S.me = null;
    S.stack = [];
    history.replaceState(null, '', location.pathname + location.search);
    await start();
    say(`Now showing ${isOwner() ? `${ownerName()}'s` : `${helperName()}'s`} view`, 400);
  },
  async 'reset-demo'() {
    if (!window.confirm('Start the practice copy over? Your practice changes go away.')) return;
    await db.reset();
    S.drafts = {};
    await refresh();
    render({ focus: 'none' });
    $('#page-title')?.focus();
    say('The practice copy is back to the start');
  },
  async install() {
    const ev = S.installPrompt;
    if (!ev) return;
    S.installPrompt = null;
    ev.prompt();
    await ev.userChoice;
    render({ nav: true });
  },
};

/* ---------- forms ---------- */

function invalid(id, msg) {
  alertMsg(msg);
  $(`#${id}`)?.focus();
}

function normalizeLink(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[^\s/]+\.[^\s/]+/.test(s)) return `https://${s}`;
  return undefined; // not a link
}

async function readWishDescription(id, link) {
  S.reading.add(id);
  redraw();
  try {
    const r = await db.readLink(link);
    await refresh();
    const w = IX.wishById.get(id);
    if (r.description && w && !w.description) {
      await db.updateWish(id, { description: r.description });
      await refresh();
      say(`Found the store description for ${w.name}`);
    }
  } finally {
    S.reading.delete(id);
    redraw();
  }
}

function readDraftLink() {
  const d = S.drafts.suggest;
  const link = normalizeLink(d?.link);
  if (!link || link === S.readFor) return S.readingDraft;
  S.readFor = link;
  S.readDone = false;
  d.description = '';
  const p = db.readLink(link).then((r) => {
    if (S.readingDraft !== p) return;
    if (r.description) d.description = r.description;
    const found = U.nameFromTitle(r.title);
    if (!U.cleanName(d.name) && found) {
      d.name = found;
      const input = $('#sg-name');
      if (input && !input.value) input.value = found;
    }
  }).finally(() => {
    if (S.readingDraft === p) { S.readingDraft = null; S.readDone = true; }
    const box = $('#desc-preview');
    if (box) box.innerHTML = descPreview();
  });
  S.readingDraft = p;
  const box = $('#desc-preview');
  if (box) box.innerHTML = descPreview();
  return p;
}

const FORMS = {
  async login(form, submitter) {
    const fd = new FormData(form);
    const msg = $('#login-msg');
    msg.textContent = '';
    const btns = form.querySelectorAll('button');
    btns.forEach((b) => { b.disabled = true; });
    try {
      const email = loginToEmail(fd.get('login'));
      const pw = String(fd.get('password') || '');
      if (pw.length < 8) throw new Error('weak_password');
      if (submitter?.value === 'up') await db.createLogin(email, pw);
      else await db.signIn(email, pw);
      await start();
    } catch (e) {
      console.error(e);
      msg.textContent = '';
      setTimeout(() => { msg.textContent = friendly(e); }, 60);
    } finally {
      btns.forEach((b) => { b.disabled = false; });
    }
  },
  search() { updateSearch('search', true); },
  pick() { updateSearch('pick', true); },
  async 'add-piece'(form) {
    const dk = form.dataset.draft;
    const d = S.drafts[dk];
    const wishId = form.dataset.wish || null;
    d.name = U.cleanName($('#name').value);
    if (!d.name) return invalid('name', 'Give the piece a name.');
    const left = typedTag(`d:${dk}`);
    if (left) {
      if (left.length > 40) return invalid('tag-input', 'Tags can be up to 40 characters.');
      const close = closeTagsFor(`d:${dk}`, left);
      if (close.length) return invalid('tag-input', closeTagsMsg(left, close));
      if (!d.tags.some((t) => U.tagKey(t) === U.tagKey(left))) d.tags.push(left);
    }
    const id = await db.addPiece(d.name, d.tags, wishId);
    const name = d.name;
    delete S.drafts[dk];
    S.tagTyped[`d:${dk}`] = '';
    await refresh();
    if (wishId) {
      go(`piece/${id}`, { replace: true });
      say(`Moved ${name} to your collection`, 400);
    } else {
      render({ focus: 'name' });
      say(`Saved ${name}. Ready for the next piece.`);
    }
  },
  async rename(form) {
    const name = U.cleanName($('#rename').value);
    if (!name) return invalid('rename', 'The name can\'t be empty.');
    if (form.dataset.kind === 'piece') await db.renamePiece(form.dataset.id, name);
    else await db.renameSet(form.dataset.id, name);
    await refresh();
    back();
    say(`Renamed to ${name}`, 400);
  },
  async 'new-set'(form) {
    const name = U.cleanName($('#set-name').value);
    if (!name) return invalid('set-name', 'Give the set a name.');
    const s = await db.addSet(name);
    const pieceId = form.dataset.piece;
    if (pieceId) await db.addToSet(s.id, pieceId);
    await refresh();
    if (pieceId) {
      // Made from a piece's "Add to a set": back to that piece, past the set list.
      backTo(2, `piece/${pieceId}`);
      say(`Made ${name} with ${IX.pieceById.get(pieceId)?.name}`, 400);
    } else {
      go(`set/${s.id}`, { replace: true });
      say(`Made ${name}`, 400);
    }
  },
  async wish(form) {
    const id = form.dataset.id || null;
    const name = U.cleanName($('#wf-name').value);
    const link = normalizeLink($('#wf-link').value);
    const description = String($('#wf-desc').value || '').trim().slice(0, 2000) || null;
    if (!name) return invalid('wf-name', 'Give it a name.');
    if (link === undefined) return invalid('wf-link', "That link doesn't look like a web address. Leave it empty if there isn't one.");
    const row = id
      ? await db.updateWish(id, { name, link, description })
      : await db.addWish({ name, link, description });
    delete S.drafts[form.dataset.draft];
    await refresh();
    if (id) { back(); say(`Saved changes to ${name}`, 400); } else { go(`wish/${row.id}`, { replace: true }); say(`Saved ${name} to your wish list`, 400); }
    // After the page change lands, so the reading note draws on the item's page.
    if (link && !description) setTimeout(() => readWishDescription(row.id, link), 100);
  },
  async suggest() {
    const d = S.drafts.suggest;
    d.name = U.cleanName($('#sg-name').value);
    const link = normalizeLink($('#sg-link').value);
    d.note = String($('#sg-note').value || '').trim().slice(0, 500);
    if (!d.name) return invalid('sg-name', 'Give it a name.');
    if (link === undefined) return invalid('sg-link', "That link doesn't look like a web address. Leave it empty if there isn't one.");
    d.link = link || '';
    if (link) {
      const pending = readDraftLink();
      if (pending) { say('Reading the store page first'); await pending; }
    }
    const row = await db.sendSuggestion({ name: d.name, link, note: d.note || null, description: d.description || null });
    db.notify(row.id);
    delete S.drafts.suggest;
    S.readFor = null;
    S.readDone = false;
    await refresh();
    go('sent', { replace: true });
    say(`Sent to ${ownerName()}`, 400);
  },
  async 'rename-tag'(form) {
    const t = IX.tagById.get(form.dataset.id);
    const name = U.cleanName($('#tag-name').value);
    if (!name) return invalid('tag-name', "The tag can't be empty.");
    if (name.length > 40) return invalid('tag-name', 'Tags can be up to 40 characters.');
    const newId = await db.renameTag(t.id, name);
    await refresh();
    if (newId !== t.id) {
      go(`tag/${newId}`, { replace: true });
      say(`Merged ${t.name} into ${IX.tagById.get(newId)?.name || name}`, 400);
    } else {
      render({ nav: true });
      say(`Renamed to ${name}`, 400);
    }
  },
  async 'add-piercing'() {
    const f = S.pform;
    const typed = U.cleanName(f.other);
    let place;
    if (f.side === 'other' || f.place === 'typed') {
      if (!typed) return invalid('place-other', 'Name the piercing, for example nose.');
      place = typed;
    } else place = f.place;
    const row = await db.addPiercing(f.side, place);
    f.other = '';
    await reloadAndDraw('add-piercing');
    say(`Added ${IX.piercingById.get(row.id)?.label || place}`);
  },
  async 'my-password'(form) {
    const pw = form.querySelector('input').value;
    if (pw.length < 8) return invalid(form.querySelector('input').id, 'Passwords need at least 8 characters.');
    await db.changePassword(pw);
    form.reset();
    say('Your password is changed');
  },
  async 'owner-password'(form) {
    const pw = form.querySelector('input').value;
    if (pw.length < 8) return invalid(form.querySelector('input').id, 'Passwords need at least 8 characters.');
    await db.resetOwnerPassword(pw);
    form.reset();
    say(`Done. Tell ${ownerName()} the new password.`);
  },
};

/* ---------- typing: search, pickers, tag field, drafts ---------- */

const timers = {};
function debounce(name, fn, ms) {
  clearTimeout(timers[name]);
  timers[name] = setTimeout(fn, ms);
}

function updateSearch(kind, now = false) {
  const run = () => {
    const path = parts(currentPath());
    let box;
    let count;
    if (kind === 'search') {
      box = $('#results');
      if (!box) return;
      box.innerHTML = collectionResults();
      count = filteredPieces(S.query).length;
    } else {
      box = $('#pick-results');
      if (!box) return;
      box.innerHTML = path[2] === 'slot' ? slotResults(path[1], path[3]) : setAddResults(path[1]);
      count = filteredPieces(S.pickQuery).length;
    }
    S.lastHtml = view(currentPath());
    const q = kind === 'search' ? S.query : S.pickQuery;
    if (!U.searchWords(q).length) say(plural(count, 'piece'));
    else say(count ? matchText(count) : `No pieces match ${U.cleanName(q)}`);
  };
  if (now) { clearTimeout(timers[kind]); run(); } else debounce(kind, run, 700);
}

document.addEventListener('input', (e) => {
  const el = e.target;
  const kind = el.dataset?.input;
  if (!kind) return;
  if (kind === 'search') { S.query = el.value; updateSearch('search'); }
  else if (kind === 'pick') { S.pickQuery = el.value; updateSearch('pick'); }
  else if (kind === 'tag') {
    const ctx = el.closest('.tag-entry').dataset.ctx;
    S.tagTyped[ctx] = el.value;
    $('#tag-matches').innerHTML = tagMatchesHtml(ctx);
    const addBtn = $('#tag-add');
    if (addBtn) addBtn.textContent = addTagLabel(ctx);
    S.lastHtml = view(currentPath());
    debounce('tag', () => {
      const n = $('#tag-matches')?.querySelectorAll('.chip:not(.chip-new)').length || 0;
      if (!U.cleanName(el.value)) return;
      if (n) say(`${plural(n, 'matching tag')} below`);
      else if (U.cleanName(el.value).length <= 40) say('New tag. The next button adds it.');
    }, 900);
  } else if (kind === 'draft') {
    const d = S.drafts[el.dataset.draft];
    if (d) d[el.dataset.field] = el.value;
    if (el.dataset.draft === 'suggest' && el.dataset.field === 'link') {
      S.readFor = null;
      S.readDone = false;
      if (d) d.description = '';
      const box = $('#desc-preview');
      if (box) box.innerHTML = descPreview();
    }
  } else if (kind === 'pform') {
    S.pform[el.dataset.field] = el.value;
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset?.input === 'draft' && el.dataset.draft === 'suggest' && el.dataset.field === 'link') readDraftLink();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  const el = e.target;
  if (el.id === 'tag-input') {
    e.preventDefault();
    const ctx = el.closest('.tag-entry').dataset.ctx;
    if (!typedTag(ctx)) { clearTimeout(timers.tag); return; }
    run(() => addTypedTag(ctx));
  } else if (el.id === 'name' && el.closest('[data-form="add-piece"]')) {
    e.preventDefault();
    $('#tag-input')?.focus();
  }
});

/* ---------- clicks and submits ---------- */

function run(fn) {
  if (S.busy) return;
  S.busy = true;
  clearAlert();
  let p;
  try { p = Promise.resolve(fn()); } catch (err) { p = Promise.reject(err); }
  p.catch((err) => {
    console.error(err);
    if (isNetwork(err) && !S.me) showUnreachable();
    else alertMsg(friendly(err));
  }).finally(() => { S.busy = false; });
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (a) {
    if (a.dataset.nav) {
      S.stack = [];
      if (a.dataset.nav === 'collection') S.query = '';
    } else {
      rememberFocus(a.dataset.key);
    }
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  e.preventDefault();
  if (el.getAttribute('aria-disabled') === 'true') {
    if (el.dataset.why) say(el.dataset.why);
    return;
  }
  const fn = ACTIONS[el.dataset.act];
  if (fn) run(() => fn(el));
});

document.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const fn = FORMS[form.dataset.form];
  if (fn) run(() => fn(form, e.submitter));
});

/* ============================ boot ============================ */

function takeShare() {
  const p = new URLSearchParams(location.search);
  const sh = { title: p.get('title'), text: p.get('text'), url: p.get('url') };
  if (sh.title || sh.text || sh.url) {
    sessionStorage.setItem('jb-share', JSON.stringify(sh));
    ['title', 'text', 'url'].forEach((k) => p.delete(k));
    const qs = p.toString().replace(/=(&|$)/g, '$1');
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
  }
  const saved = sessionStorage.getItem('jb-share');
  return saved ? JSON.parse(saved) : null;
}

function startFromShare(shared) {
  const draft = U.shareToDraft(shared);
  if (isOwner()) {
    S.drafts['wish-new'] = { name: draft.name, link: draft.link, description: '' };
    history.replaceState(null, '', '#add-wish');
  } else {
    S.drafts.suggest = { name: draft.name, link: draft.link, note: '', description: '' };
    S.readFor = null;
    history.replaceState(null, '', '#suggest');
  }
  onRoute();
  if (!isOwner() && draft.link) readDraftLink();
}

async function start() {
  if (S.starting || S.me) return;
  S.starting = true;
  try {
    let me;
    try {
      me = await db.me();
    } catch (e) {
      if (isNetwork(e)) { showUnreachable(); return; }
      await db.signOut();
      showLogin(`This login isn't set up for ${APP}.`);
      return;
    }
    S.me = me;
    S.profiles = await db.profiles();
    document.body.dataset.role = me.role;
    await refresh();
    knownNew = new Set(newSuggestions().map((s) => s.id));
    S.stack = [];
    const shared = takeShare();
    if (shared) {
      sessionStorage.removeItem('jb-share');
      startFromShare(shared);
    } else {
      if (!location.hash) history.replaceState(null, '', `#${home()}`);
      onRoute();
    }
    db.subscribe(softRefresh);
    if (!isDemo) syncPush(db);
  } catch (e) {
    console.error(e);
    if (isNetwork(e)) showUnreachable();
    else alertMsg(friendly(e));
  } finally {
    S.starting = false;
  }
}

async function boot() {
  $('#demo-banner').hidden = !isDemo;
  takeShare();
  if (await db.session()) await start();
  else { showLogin(); }
}

window.addEventListener('hashchange', onRoute);
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installPrompt = e; });
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me) softRefresh(); });
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.route && S.me) { S.stack = []; go(e.data.route); softRefresh(); }
});
db.onAuth((session, event) => {
  if (event === 'SIGNED_OUT' && S.me) { S.me = null; showLogin(); }
});
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('service worker', e));
}

boot().catch((e) => { console.error(e); showUnreachable(); });
