// Reads a store page for its product name and description. Best effort: big
// stores often block it, and then the app keeps just the name and link.
// Only signed-in members can call it, and it refuses anything that could reach
// a private network, so it can't be used as an open proxy.
import { createClient } from "npm:@supabase/supabase-js@2";
import { extract } from "./extract.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const MAX_BYTES = 2_000_000;
const MAX_HOPS = 5;
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; JewelBoxLinkReader/1.0; +https://randynallen-ux.github.io/jewel-box/)",
  "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
  "Accept-Language": "en-US,en;q=0.8",
};

const BLOCKED_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|arpa)$/i;

function privateV4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}
function privateV6(ip: string): boolean {
  const s = ip.toLowerCase();
  if (s === "::" || s === "::1") return true;
  if (s.startsWith("::ffff:")) return privateV4(s.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s);
}

async function safeUrl(raw: string): Promise<URL | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  if (u.port && !["80", "443"].includes(u.port)) return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host.includes(".") || BLOCKED_NAMES.test(host)) return null;
  // Literal IP addresses are never store pages.
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return null;
  for (const type of ["A", "AAAA"] as const) {
    try {
      const addrs = await Deno.resolveDns(host, type);
      if (addrs.some((ip) => (type === "A" ? privateV4(ip) : privateV6(ip)))) return null;
    } catch {
      // No record of this type (or DNS lookups aren't allowed here): fetch decides.
    }
  }
  return u;
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(size, MAX_BYTES));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, all.length - off);
    all.set(c.subarray(0, take), off);
    off += take;
    if (off >= all.length) break;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(all);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: "unauthorized" }, 401);
    const { data: me } = await admin.from("profiles").select("id").eq("id", user.id).maybeSingle();
    if (!me) return json({ error: "not_allowed" }, 403);

    const { url } = await req.json();
    let u = await safeUrl(String(url ?? "").slice(0, 2000));
    if (!u) return json({ error: "bad_url" }, 400);

    const deadline = AbortSignal.timeout(10_000);
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const res = await fetch(u, { redirect: "manual", headers: HEADERS, signal: deadline });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        const next = await safeUrl(new URL(loc, u).toString());
        if (!next) return json({ final_url: u.toString() });
        u = next;
        continue;
      }
      const type = res.headers.get("content-type") || "";
      if (!res.ok || !/html/i.test(type)) {
        await res.body?.cancel();
        return json({ final_url: u.toString() });
      }
      const found = extract(await readCapped(res));
      return json({ final_url: u.toString(), ...found });
    }
    return json({ final_url: u.toString() });
  } catch (e) {
    // Timeouts and blocked stores land here: best effort, so answer with nothing.
    console.error((e as Error).message);
    return json({});
  }
});
