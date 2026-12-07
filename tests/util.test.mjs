// Run: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  esc, cleanName, listText, searchWords, matchesSearch, tagMatches, piercingLabels, shareToDraft, nameFromTitle, firstUrl, plural,
} from '../js/util.js';

test('esc covers HTML specials', () => {
  assert.equal(esc(`<a href="x">Tom's & Co</a>`), '&lt;a href=&quot;x&quot;&gt;Tom&#39;s &amp; Co&lt;/a&gt;');
  assert.equal(esc(null), '');
});

test('cleanName collapses spaces like the database does', () => {
  assert.equal(cleanName('  Gold   hoops \n'), 'Gold hoops');
});

test('plural and listText read naturally', () => {
  assert.equal(plural(1, 'piece'), '1 piece');
  assert.equal(plural(3, 'piece'), '3 pieces');
  assert.equal(listText([]), '');
  assert.equal(listText(['Left lobe 1']), 'Left lobe 1');
  assert.equal(listText(['a', 'b']), 'a and b');
  assert.equal(listText(['a', 'b', 'c']), 'a, b and c');
});

test('search needs every word in the name or a tag', () => {
  const w = searchWords('  Gold  HOOP ');
  assert.deepEqual(w, ['gold', 'hoop']);
  assert.ok(matchesSearch(w, 'Gold hoops', ['earrings']));
  assert.ok(matchesSearch(w, 'Big hoops', ['gold']));
  assert.ok(!matchesSearch(w, 'Gold chain', ['necklace']));
  assert.ok(matchesSearch([], 'anything', []));
});

test('tag matching offers close variants both ways, and every tag A to Z when empty', () => {
  const tags = [
    { id: 1, name: 'gold', count: 6 },
    { id: 2, name: 'studs', count: 3 },
    { id: 3, name: 'golden hour', count: 1 },
    { id: 4, name: 'silver', count: 5 },
    { id: 5, name: 'earrings', count: 7 },
  ];
  let r = tagMatches('Gold', tags);
  assert.equal(r.exact.id, 1);
  assert.deepEqual(r.matches.map((t) => t.id), [1, 3]);
  r = tagMatches('golden', tags);
  assert.equal(r.exact, null);
  assert.deepEqual(r.matches.map((t) => t.id), [3, 1], 'golden offers golden hour first, then gold');
  r = tagMatches('stud', tags);
  assert.deepEqual(r.matches.map((t) => t.id), [2]);
  r = tagMatches('', tags);
  assert.ok(r.all);
  assert.deepEqual(r.matches.map((t) => t.id), [5, 1, 3, 4, 2]);
  assert.deepEqual(tagMatches('', tags, new Set([1, 5])).matches.map((t) => t.id), [3, 4, 2]);
  r = tagMatches('gold', tags, new Set([1]));
  assert.equal(r.exact.id, 1, 'exact is found even when already on the piece');
  assert.deepEqual(r.matches.map((t) => t.id), [3]);
});

test('piercing labels sort left, right, other and number repeats', () => {
  const rows = [
    { id: 'n', side: 'other', place: 'nose', created_at: '2026-01-05' },
    { id: 'r1', side: 'right', place: 'Lobe', created_at: '2026-01-01' },
    { id: 'l2', side: 'left', place: 'Lobe', created_at: '2026-01-02' },
    { id: 'lh', side: 'left', place: 'Helix', created_at: '2026-01-03' },
    { id: 'l1', side: 'left', place: 'Lobe', created_at: '2026-01-01' },
    { id: 'lf', side: 'left', place: 'forward helix', created_at: '2026-01-04' },
  ];
  const out = piercingLabels(rows).map((x) => `${x.id}:${x.label}`);
  assert.deepEqual(out, [
    'l1:Left lobe 1', 'l2:Left lobe 2', 'lh:Left helix', 'lf:Left forward helix',
    'r1:Right lobe', 'n:Nose',
  ]);
});

test('shares from Android become a name and a link', () => {
  assert.deepEqual(
    shareToDraft({ title: 'Opal Drop Earrings | Shop', text: 'Look https://shop.example.com/opal?x=1.', url: '' }),
    { name: 'Opal Drop Earrings', link: 'https://shop.example.com/opal?x=1' },
  );
  assert.deepEqual(
    shareToDraft({ title: '', text: 'Gold cuff https://a.example.com/c', url: '' }),
    { name: 'Gold cuff', link: 'https://a.example.com/c' },
  );
  assert.deepEqual(
    shareToDraft({ title: 'Ring', text: '', url: 'https://b.example.com/r' }),
    { name: 'Ring', link: 'https://b.example.com/r' },
  );
  assert.deepEqual(
    shareToDraft({
      title: 'Forever & Always Infinity Charm | Pendant | Gold plated | Pandora US',
      url: 'https://us.pandora.net/en/charms/forever-always-infinity-charm/763243C00.html',
    }),
    {
      name: 'Forever & Always Infinity Charm, Pendant, Gold plated',
      link: 'https://us.pandora.net/en/charms/forever-always-infinity-charm/763243C00.html',
    },
  );
  const long = shareToDraft({ title: 'word '.repeat(40), url: '' });
  assert.ok(long.name.length <= 120 && long.name.endsWith('...'));
  assert.equal(firstUrl('see (https://x.example.com/a).'), 'https://x.example.com/a');
});

test('store titles lose the shop name and read without bars', () => {
  assert.equal(nameFromTitle('Pearl Bracelet | Shop'), 'Pearl Bracelet');
  assert.equal(nameFromTitle('Yellow Sunflower Gold Charm'), 'Yellow Sunflower Gold Charm');
  assert.equal(nameFromTitle('Hoops|Silver | Shop'), 'Hoops, Silver');
  assert.equal(nameFromTitle(' | Gold | '), 'Gold');
  assert.equal(nameFromTitle(null), '');
});
