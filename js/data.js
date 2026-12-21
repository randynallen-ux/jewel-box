// Data layer. `db` talks to Supabase, or to an in-browser practice copy when no
// project is configured yet or the address has ?demo. Both sides have the same
// methods and raise the same error codes, so the app can't tell them apart.

import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { cleanName, tagKey } from './util.js';

export const isDemo = !SUPABASE_URL || new URLSearchParams(location.search).has('demo');

/* ======================= Supabase ======================= */

/*
 * A request that hangs (a phone waking from sleep can leave one hanging) gives up after
 * 25 seconds with an error she hears. Without a limit the app would wait on it forever,
 * ignoring every other button until she closed the app.
 */
const LIMIT_MS = 25000;
function timedFetch(input, init = {}) {
  if (typeof AbortSignal === 'undefined' || !AbortSignal.timeout) return fetch(input, init);
  let signal = AbortSignal.timeout(LIMIT_MS);
  if (init.signal) {
    if (!AbortSignal.any) return fetch(input, init);
    signal = AbortSignal.any([init.signal, signal]);
  }
  return fetch(input, { ...init, signal });
}

async function makeReal() {
  // Pinned: the version this app was last checked with (2026-12-20). "@2" would pick up
  // every new release the day it ships, untested on her phone.
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm');
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    global: { fetch: timedFetch },
  });
  const ok = ({ data, error }) => { if (error) throw error; return data; };
  let channel = null;

  // PostgREST returns at most 1000 rows a call; a big collection has more piece tags than that.
  async function all(table, cols, orderBy) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      let q = sb.from(table).select(cols);
      for (const c of orderBy) q = q.order(c);
      const rows = ok(await q.range(from, from + 999));
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  async function call(name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (data?.error) throw new Error(data.error);
    if (error) {
      let code = null;
      try { code = (await error.context?.json?.())?.error; } catch { /* not JSON */ }
      throw new Error(code || error.message || 'server_error');
    }
    return data || {};
  }

  return {
    async session() { return (await sb.auth.getSession()).data.session; },
    onAuth(cb) { sb.auth.onAuthStateChange((event, s) => cb(s, event)); },
    async signIn(email, password) { ok(await sb.auth.signInWithPassword({ email, password })); },
    async createLogin(email, password) {
      await call('sign-up', { email, password });
      ok(await sb.auth.signInWithPassword({ email, password }));
    },
    async signOut() { if (channel) sb.removeChannel(channel); channel = null; await sb.auth.signOut(); },
    async changePassword(pw) { ok(await sb.auth.updateUser({ password: String(pw) })); },
    async resetOwnerPassword(pw) { await call('reset-password', { password: String(pw) }); },
    async me() {
      const { data: { user }, error } = await sb.auth.getUser();
      if (!user) {
        // No answer (no connection, too slow, server trouble) isn't "not signed in":
        // only a definite 4xx from the server is.
        if (error && !(error.status >= 400 && error.status < 500)) {
          throw Object.assign(new Error(`NetworkError: ${error.message || error.name}`), { name: 'NetworkError' });
        }
        throw new Error('no_user');
      }
      return ok(await sb.from('profiles').select('*').eq('id', user.id).single());
    },
    async profiles() { return ok(await sb.from('profiles').select('*')); },

    async loadAll(owner) {
      const jobs = [
        all('pieces', '*', ['id']),
        all('tags', '*', ['id']),
        all('piece_tags', 'piece_id, tag_id', ['piece_id', 'tag_id']),
        all('wish_items', '*', ['id']),
        all('suggestions', '*', ['id']),
      ];
      if (owner) {
        jobs.push(
          all('sets', '*', ['id']),
          all('set_pieces', 'set_id, piece_id', ['set_id', 'piece_id']),
          all('set_slots', 'set_id, piercing_id, piece_id', ['set_id', 'piercing_id']),
          all('piercings', '*', ['id']),
        );
      }
      const [pieces, tags, pieceTags, wish, suggestions, sets = [], setPieces = [], setSlots = [], piercings = []] = await Promise.all(jobs);
      return { pieces, tags, pieceTags, wish, suggestions, sets, setPieces, setSlots, piercings };
    },

    async addPiece(name, tags, fromWish = null) {
      return ok(await sb.rpc('add_piece', { p_name: name, p_tags: tags, p_from_wish: fromWish }));
    },
    async renamePiece(id, name) { ok(await sb.from('pieces').update({ name: cleanName(name) }).eq('id', id)); },
    async deletePiece(id) { ok(await sb.from('pieces').delete().eq('id', id)); },
    async addTag(pieceId, name) { return ok(await sb.rpc('add_tag', { p_piece: pieceId, p_name: name })); },
    /** A tag on no piece yet; an existing tag of that name is returned as is. */
    async makeTag(name) { return ok(await sb.rpc('tag_id_for', { p_name: name })); },
    async removeTag(pieceId, tagId) { ok(await sb.from('piece_tags').delete().eq('piece_id', pieceId).eq('tag_id', tagId)); },
    async renameTag(id, name) { return ok(await sb.rpc('rename_tag', { p_id: id, p_name: name })); },
    async deleteTag(id) { ok(await sb.from('tags').delete().eq('id', id)); },

    async addSet(name) { return ok(await sb.from('sets').insert({ name: cleanName(name) }).select().single()); },
    async renameSet(id, name) { ok(await sb.from('sets').update({ name: cleanName(name) }).eq('id', id)); },
    async deleteSet(id) { ok(await sb.from('sets').delete().eq('id', id)); },
    async addToSet(setId, pieceId) { ok(await sb.from('set_pieces').insert({ set_id: setId, piece_id: pieceId })); },
    async removeFromSet(setId, pieceId) { ok(await sb.from('set_pieces').delete().eq('set_id', setId).eq('piece_id', pieceId)); },
    async fillSlot(setId, piercingId, pieceId) {
      ok(await sb.from('set_slots').upsert({ set_id: setId, piercing_id: piercingId, piece_id: pieceId }, { onConflict: 'set_id,piercing_id' }));
    },
    async clearSlot(setId, piercingId) { ok(await sb.from('set_slots').delete().eq('set_id', setId).eq('piercing_id', piercingId)); },
    async addPiercing(side, place) { return ok(await sb.from('piercings').insert({ side, place: cleanName(place) }).select().single()); },
    async deletePiercing(id) { ok(await sb.from('piercings').delete().eq('id', id)); },

    async addWish(w) { return ok(await sb.from('wish_items').insert(w).select().single()); },
    async updateWish(id, patch) { return ok(await sb.from('wish_items').update(patch).eq('id', id).select().single()); },
    async deleteWish(id) { ok(await sb.from('wish_items').delete().eq('id', id)); },

    async sendSuggestion(s) { return ok(await sb.from('suggestions').insert(s).select().single()); },
    async acceptSuggestion(id) { return ok(await sb.rpc('accept_suggestion', { p_id: id })); },
    async dismissSuggestion(id) { ok(await sb.from('suggestions').update({ status: 'dismissed' }).eq('id', id)); },
    async notify(id) {
      try { await call('notify', { suggestion_id: id }); } catch (e) { console.warn('notify failed', e); }
    },
    async readLink(url) {
      try { return await call('read-link', { url }); } catch { return {}; }
    },
    async pushKey() { return (await call('push-key', {})).public; },
    async savePush(s) { ok(await sb.rpc('save_push_subscription', { p_endpoint: s.endpoint, p_p256dh: s.p256dh, p_auth: s.auth })); },

    subscribe(cb) {
      if (channel) sb.removeChannel(channel);
      channel = sb.channel('jewel-box');
      for (const table of ['suggestions', 'pieces', 'tags', 'piece_tags', 'wish_items']) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, cb);
      }
      channel.subscribe();
    },
  };
}

/* ======================= Practice copy ======================= */

function makeDemo() {
  const KEY = 'jewelbox-demo-v1';
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`.replace('.', ''));
  const now = () => new Date().toISOString();
  const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
  const BROOKE = 'demo-brooke';
  const RANDY = 'demo-randy';
  const fail = (code) => { throw new Error(code); };

  function seed() {
    const st = {
      role: 'owner',
      profiles: [
        { id: BROOKE, role: 'owner', display_name: 'Brooke' },
        { id: RANDY, role: 'helper', display_name: 'Randy' },
      ],
      pieces: [], tags: [], pieceTags: [], sets: [], setPieces: [], setSlots: [], piercings: [], wish: [], suggestions: [],
    };
    const tagId = (name) => {
      let t = st.tags.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!t) { t = { id: uid(), owner_id: BROOKE, name, created_at: ago(60) }; st.tags.push(t); }
      return t.id;
    };
    const piece = (name, tags, days, extra = {}) => {
      const p = { id: uid(), owner_id: BROOKE, name, link: null, store_description: null, created_at: ago(days), updated_at: ago(days), ...extra };
      st.pieces.push(p);
      for (const t of tags) st.pieceTags.push({ piece_id: p.id, tag_id: tagId(t) });
      return p;
    };
    const hoops = piece('Gold hoops', ['gold', 'hoops', 'earrings'], 50);
    piece('Silver hoops', ['silver', 'hoops', 'earrings'], 49);
    piece('Diamond studs', ['silver', 'studs', 'earrings', 'sparkly'], 48);
    const pearls = piece('Pearl studs', ['pearl', 'studs', 'earrings'], 47);
    piece('Gold huggies', ['gold', 'huggies', 'earrings'], 46);
    const stars = piece('Tiny star studs', ['gold', 'studs', 'earrings'], 45);
    piece('Helix cuff', ['silver', 'cartilage'], 44);
    const chain = piece('Gold chain necklace', ['gold', 'necklace', 'layering'], 43);
    piece('Pearl choker', ['pearl', 'necklace'], 42);
    piece('Tennis bracelet', ['silver', 'bracelet', 'sparkly'], 41);
    const charm = piece('Charm bracelet', ['silver', 'bracelet'], 40, {
      link: 'https://example.com/charm-bracelet',
      store_description: 'Sterling silver link bracelet with a lobster clasp. Fits charms up to 4 mm.',
    });
    piece('Stacking rings', ['gold', 'ring', 'layering'], 39);

    const pierce = (side, place, days) => { const x = { id: uid(), owner_id: BROOKE, side, place, created_at: ago(days) }; st.piercings.push(x); return x; };
    const l1 = pierce('left', 'Lobe', 30);
    const l2 = pierce('left', 'Lobe', 29);
    pierce('left', 'Helix', 28);
    const r1 = pierce('right', 'Lobe', 30);
    pierce('right', 'Lobe', 29);

    const friday = { id: uid(), owner_id: BROOKE, name: 'Friday dinner', created_at: ago(10) };
    const work = { id: uid(), owner_id: BROOKE, name: 'Work days', created_at: ago(9) };
    st.sets.push(friday, work);
    st.setSlots.push(
      { set_id: friday.id, piercing_id: l1.id, piece_id: hoops.id },
      { set_id: friday.id, piercing_id: r1.id, piece_id: hoops.id },
      { set_id: friday.id, piercing_id: l2.id, piece_id: stars.id },
      { set_id: work.id, piercing_id: l1.id, piece_id: pearls.id },
      { set_id: work.id, piercing_id: r1.id, piece_id: pearls.id },
    );
    st.setPieces.push(
      { set_id: friday.id, piece_id: chain.id },
      { set_id: work.id, piece_id: charm.id },
    );

    const added = {
      id: uid(), owner_id: BROOKE, from_id: RANDY, name: 'Birthstone ring', link: 'https://example.com/birthstone-ring',
      note: 'For your birthday?', description: 'Dainty gold band with a single round birthstone.', status: 'added',
      notified_at: ago(20), created_at: ago(20), decided_at: ago(19),
    };
    st.suggestions.push(
      added,
      {
        id: uid(), owner_id: BROOKE, from_id: RANDY, name: 'Rose gold ear climbers', link: 'https://example.com/ear-climbers',
        note: 'These would look great with your helix.', description: 'Rose gold plated climbers that follow the curve of the ear. Sold as a pair.',
        status: 'new', notified_at: ago(2), created_at: ago(2), decided_at: null,
      },
      {
        id: uid(), owner_id: BROOKE, from_id: RANDY, name: 'Silver cuff bracelet', link: null,
        note: 'Saw this at the market today.', description: null,
        status: 'new', notified_at: ago(1), created_at: ago(1), decided_at: null,
      },
    );
    st.wish.push(
      {
        id: uid(), owner_id: BROOKE, name: 'Opal drop earrings', link: 'https://example.com/opal-drops',
        description: 'Gold vermeil drops with a pear-shaped opal. 25 mm long, sold as a pair.',
        note: null, from_suggestion: null, created_at: ago(15), updated_at: ago(15),
      },
      { id: uid(), owner_id: BROOKE, name: 'Gold paperclip chain', link: null, description: null, note: null, from_suggestion: null, created_at: ago(12), updated_at: ago(12) },
      {
        id: uid(), owner_id: BROOKE, name: 'Birthstone ring', link: added.link, description: added.description,
        note: added.note, from_suggestion: added.id, created_at: ago(19), updated_at: ago(19),
      },
    );
    return st;
  }

  let st;
  try { st = JSON.parse(localStorage.getItem(KEY)); } catch { st = null; }
  if (!st || !st.pieces) st = seed();
  const save = () => localStorage.setItem(KEY, JSON.stringify(st));
  save();
  const listeners = [];
  const changed = () => { save(); };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const meId = () => (st.role === 'owner' ? BROOKE : RANDY);
  const owner = () => { if (st.role !== 'owner') fail('not_allowed'); };
  const need = (cond, code) => { if (!cond) fail(code); };
  const checkName = (n, max) => { const c = cleanName(n); need(c.length >= 1 && c.length <= max, 'bad_name'); return c; };
  const checkLink = (l) => { if (!l) return null; need(/^https?:\/\//.test(l) && l.length <= 2000, 'bad_link'); return l; };
  const tagIdFor = (name) => {
    const n = cleanName(name);
    need(n, 'empty_tag');
    need(n.length <= 40, 'tag_too_long');
    let t = st.tags.find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (!t) { t = { id: uid(), owner_id: BROOKE, name: n, created_at: now() }; st.tags.push(t); }
    return t.id;
  };
  let loggedIn = sessionStorage.getItem(`${KEY}-in`) === '1';

  return {
    demo: true,
    async session() { return loggedIn ? { demo: true } : null; },
    onAuth() {},
    async signIn(email) {
      if (/^randy@/.test(email)) st.role = 'helper';
      else if (/^brooke@/.test(email)) st.role = 'owner';
      save();
      loggedIn = true; sessionStorage.setItem(`${KEY}-in`, '1');
    },
    async createLogin(email, pw) { await this.signIn(email, pw); },
    async signOut() { loggedIn = false; sessionStorage.removeItem(`${KEY}-in`); },
    async changePassword() {},
    async resetOwnerPassword() { if (st.role !== 'helper') fail('not_allowed'); },
    async me() { return clone(st.profiles.find((p) => p.id === meId())); },
    async profiles() { return clone(st.profiles); },

    async loadAll(isOwner) {
      const mine = st.role === 'owner';
      return clone({
        pieces: st.pieces, tags: st.tags, pieceTags: st.pieceTags, wish: st.wish,
        suggestions: st.suggestions.filter((s) => (mine ? s.owner_id === BROOKE : s.from_id === RANDY)),
        sets: isOwner ? st.sets : [], setPieces: isOwner ? st.setPieces : [],
        setSlots: isOwner ? st.setSlots : [], piercings: isOwner ? st.piercings : [],
      });
    },

    async addPiece(name, tags, fromWish = null) {
      owner();
      const w = fromWish ? st.wish.find((x) => x.id === fromWish) : null;
      if (fromWish) need(w, 'not_found');
      const p = { id: uid(), owner_id: BROOKE, name: checkName(name, 120), link: w?.link ?? null, store_description: w?.description ?? null, created_at: now(), updated_at: now() };
      const tagIds = (tags || []).map(tagIdFor);
      st.pieces.push(p);
      for (const t of new Set(tagIds)) st.pieceTags.push({ piece_id: p.id, tag_id: t });
      if (w) st.wish = st.wish.filter((x) => x.id !== fromWish);
      changed();
      return p.id;
    },
    async renamePiece(id, name) { owner(); const p = st.pieces.find((x) => x.id === id); need(p, 'not_found'); p.name = checkName(name, 120); p.updated_at = now(); changed(); },
    async deletePiece(id) {
      owner();
      st.pieces = st.pieces.filter((x) => x.id !== id);
      st.pieceTags = st.pieceTags.filter((x) => x.piece_id !== id);
      st.setPieces = st.setPieces.filter((x) => x.piece_id !== id);
      st.setSlots = st.setSlots.filter((x) => x.piece_id !== id);
      changed();
    },
    async addTag(pieceId, name) {
      owner();
      need(st.pieces.some((p) => p.id === pieceId), 'not_found');
      const t = tagIdFor(name);
      if (!st.pieceTags.some((x) => x.piece_id === pieceId && x.tag_id === t)) st.pieceTags.push({ piece_id: pieceId, tag_id: t });
      changed();
      return t;
    },
    async makeTag(name) { owner(); const t = tagIdFor(name); changed(); return t; },
    async removeTag(pieceId, tagId) { owner(); st.pieceTags = st.pieceTags.filter((x) => !(x.piece_id === pieceId && x.tag_id === tagId)); changed(); },
    async renameTag(id, name) {
      owner();
      const n = cleanName(name);
      need(n, 'empty_tag');
      need(n.length <= 40, 'tag_too_long');
      const t = st.tags.find((x) => x.id === id);
      need(t, 'not_found');
      const other = st.tags.find((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase());
      if (!other) { t.name = n; changed(); return id; }
      for (const pt of st.pieceTags.filter((x) => x.tag_id === id)) {
        if (!st.pieceTags.some((x) => x.piece_id === pt.piece_id && x.tag_id === other.id)) st.pieceTags.push({ piece_id: pt.piece_id, tag_id: other.id });
      }
      st.pieceTags = st.pieceTags.filter((x) => x.tag_id !== id);
      st.tags = st.tags.filter((x) => x.id !== id);
      changed();
      return other.id;
    },
    async deleteTag(id) { owner(); st.tags = st.tags.filter((x) => x.id !== id); st.pieceTags = st.pieceTags.filter((x) => x.tag_id !== id); changed(); },

    async addSet(name) {
      owner();
      const n = checkName(name, 80);
      need(!st.sets.some((s) => tagKey(s.name) === tagKey(n)), 'sets_owner_name');
      const s = { id: uid(), owner_id: BROOKE, name: n, created_at: now() };
      st.sets.push(s); changed(); return clone(s);
    },
    async renameSet(id, name) {
      owner();
      const n = checkName(name, 80);
      need(!st.sets.some((s) => s.id !== id && tagKey(s.name) === tagKey(n)), 'sets_owner_name');
      const s = st.sets.find((x) => x.id === id); need(s, 'not_found'); s.name = n; changed();
    },
    async deleteSet(id) {
      owner();
      st.sets = st.sets.filter((x) => x.id !== id);
      st.setPieces = st.setPieces.filter((x) => x.set_id !== id);
      st.setSlots = st.setSlots.filter((x) => x.set_id !== id);
      changed();
    },
    async addToSet(setId, pieceId) {
      owner();
      need(!st.setSlots.some((x) => x.set_id === setId && x.piece_id === pieceId), 'in_slot');
      need(!st.setPieces.some((x) => x.set_id === setId && x.piece_id === pieceId), 'set_pieces_pkey');
      st.setPieces.push({ set_id: setId, piece_id: pieceId }); changed();
    },
    async removeFromSet(setId, pieceId) { owner(); st.setPieces = st.setPieces.filter((x) => !(x.set_id === setId && x.piece_id === pieceId)); changed(); },
    async fillSlot(setId, piercingId, pieceId) {
      owner();
      const others = st.setSlots.filter((x) => x.set_id === setId && x.piece_id === pieceId && x.piercing_id !== piercingId);
      need(others.length < 2, 'pair_limit');
      st.setSlots = st.setSlots.filter((x) => !(x.set_id === setId && x.piercing_id === piercingId));
      st.setSlots.push({ set_id: setId, piercing_id: piercingId, piece_id: pieceId });
      st.setPieces = st.setPieces.filter((x) => !(x.set_id === setId && x.piece_id === pieceId));
      changed();
    },
    async clearSlot(setId, piercingId) { owner(); st.setSlots = st.setSlots.filter((x) => !(x.set_id === setId && x.piercing_id === piercingId)); changed(); },
    async addPiercing(side, place) {
      owner();
      need(['left', 'right', 'other'].includes(side), 'bad_side');
      const x = { id: uid(), owner_id: BROOKE, side, place: checkName(place, 40), created_at: now() };
      st.piercings.push(x); changed(); return clone(x);
    },
    async deletePiercing(id) { owner(); st.piercings = st.piercings.filter((x) => x.id !== id); st.setSlots = st.setSlots.filter((x) => x.piercing_id !== id); changed(); },

    async addWish(w) {
      owner();
      const row = {
        id: uid(), owner_id: BROOKE, name: checkName(w.name, 120), link: checkLink(w.link), description: w.description || null,
        note: null, from_suggestion: null, created_at: now(), updated_at: now(),
      };
      st.wish.push(row); changed(); return clone(row);
    },
    async updateWish(id, patch) {
      owner();
      const w = st.wish.find((x) => x.id === id); need(w, 'not_found');
      if ('name' in patch) patch.name = checkName(patch.name, 120);
      if ('link' in patch) patch.link = checkLink(patch.link);
      Object.assign(w, patch, { updated_at: now() }); changed(); return clone(w);
    },
    async deleteWish(id) { owner(); st.wish = st.wish.filter((x) => x.id !== id); changed(); },

    async sendSuggestion(s) {
      need(st.role === 'helper', 'not_allowed');
      const row = {
        id: uid(), owner_id: BROOKE, from_id: RANDY, name: checkName(s.name, 120), link: checkLink(s.link),
        note: s.note || null, description: s.description || null, status: 'new', notified_at: null, created_at: now(), decided_at: null,
      };
      st.suggestions.push(row); changed(); return clone(row);
    },
    async acceptSuggestion(id) {
      owner();
      const s = st.suggestions.find((x) => x.id === id); need(s, 'not_found'); need(s.status === 'new', 'already_decided');
      const w = { id: uid(), owner_id: BROOKE, name: s.name, link: s.link, description: s.description, note: s.note, from_suggestion: s.id, created_at: now(), updated_at: now() };
      st.wish.push(w);
      Object.assign(s, { status: 'added', decided_at: now() });
      changed();
      return w.id;
    },
    async dismissSuggestion(id) {
      owner();
      const s = st.suggestions.find((x) => x.id === id); need(s, 'not_found'); need(s.status === 'new', 'already_decided');
      Object.assign(s, { status: 'dismissed', decided_at: now() }); changed();
    },
    async notify() {},
    async readLink() { return {}; },
    async pushKey() { fail('demo_push'); },
    async savePush() {},
    subscribe(cb) { listeners.length = 0; listeners.push(cb); },

    /* practice-copy only */
    role() { return st.role; },
    async switchRole() { st.role = st.role === 'owner' ? 'helper' : 'owner'; save(); },
    async reset() { const role = st.role; localStorage.removeItem(KEY); st = seed(); st.role = role; save(); },
  };
}

export const db = isDemo ? makeDemo() : await makeReal();
