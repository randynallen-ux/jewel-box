// Tells Brooke's devices that Randy sent a suggestion. Only the sender can ask,
// and each suggestion notifies once (notified_at is claimed atomically).
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 3) + "..." : s);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { suggestion_id } = await req.json();
    if (typeof suggestion_id !== "string") return json({ error: "suggestion_id required" }, 400);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: "unauthorized" }, 401);

    const { data: s, error } = await admin.from("suggestions")
      .update({ notified_at: new Date().toISOString() })
      .eq("id", suggestion_id).eq("from_id", user.id).is("notified_at", null)
      .select("id, name, note, owner_id").maybeSingle();
    if (error) throw error;
    if (!s) return json({ sent: 0 });

    const { data: sender } = await admin.from("profiles").select("display_name").eq("id", user.id).maybeSingle();
    const who = sender?.display_name ?? "Randy";

    const { data: cfg } = await admin.rpc("get_push_config");
    if (!cfg?.vapid_private) return json({ sent: 0, reason: "push not set up yet" });
    webpush.setVapidDetails(cfg.vapid_subject, cfg.vapid_public, cfg.vapid_private);

    const { data: subs } = await admin.from("push_subscriptions").select("*").eq("user_id", s.owner_id);
    const payload = JSON.stringify({
      title: clip(`${who} suggested: ${s.name}`, 120),
      body: s.note ? clip(s.note, 200) : "Open Brooke's Jewel Box to hear it.",
      route: "suggestions",
      tag: `suggestion-${s.id}`,
    });
    let sent = 0;
    for (const sub of subs ?? []) {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 86400 });
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await admin.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
        else console.error("push failed", code, (e as Error).message);
      }
    }
    return json({ sent, devices: subs?.length ?? 0 });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
