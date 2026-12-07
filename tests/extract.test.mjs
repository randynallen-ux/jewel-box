// Run: node --test tests/   (Node 23.6+ runs the .ts file directly)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract, plain, decodeEntities } from '../supabase/functions/read-link/extract.ts';

test('JSON-LD product data wins over preview tags', () => {
  const html = `<html><head>
    <title>Opal Drops - Shop</title>
    <meta property="og:title" content="OG title">
    <meta property="og:description" content="OG description">
    <script type="application/ld+json">
      {"@context":"https://schema.org","@graph":[{"@type":"WebPage"},
       {"@type":"Product","name":"Opal Drop Earrings","description":"<p>Gold vermeil drops &amp; a pear-shaped opal.</p><ul><li>25 mm</li></ul>"}]}
    </script></head><body></body></html>`;
  assert.deepEqual(extract(html), {
    title: 'Opal Drop Earrings',
    description: 'Gold vermeil drops & a pear-shaped opal. 25 mm',
  });
});

test('Open Graph tags, in either attribute order, then meta description and title', () => {
  const og = `<meta content="Silver cuff &#8211; hand made" property="og:title"><meta name="description" content="Plain description">`;
  assert.deepEqual(extract(og), { title: 'Silver cuff - hand made', description: 'Plain description' });
  const bare = '<title> Ring &amp; band </title>';
  assert.deepEqual(extract(bare), { title: 'Ring & band', description: null });
});

test('Product type given as a list, and broken JSON-LD is skipped', () => {
  const html = `<script type="application/ld+json">{not json</script>
    <script type="application/ld+json">[{"@type":["Product","Thing"],"name":"Charm","description":"Sterling silver."}]</script>`;
  assert.deepEqual(extract(html), { title: 'Charm', description: 'Sterling silver.' });
});

test('plain strips tags, decodes twice, and cuts long text at a word', () => {
  assert.equal(plain('&lt;b&gt;Bold&lt;/b&gt; text', 100), 'Bold text');
  const cut = plain('word '.repeat(100), 30);
  assert.ok(cut.length <= 30 && cut.endsWith('...'), cut);
  assert.equal(plain('   ', 10), null);
  assert.equal(decodeEntities('&#x1F48E; &unknown;'), '\u{1F48E} &unknown;');
});
