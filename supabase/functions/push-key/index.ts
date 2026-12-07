// Returns the public VAPID key that devices subscribe with. The first call makes
// the key pair and stores it in private.config, so the private key never leaves
// the server and nobody has to paste it anywhere.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Apple and Google need a contact for the sender: the app's own address is enough.
const SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "https://randynallen-ux.github.io/jewel-box/";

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

    let { data: cfg } = await admin.rpc("get_push_config");
    if (!cfg?.vapid_public) {
      const keys = webpush.generateVAPIDKeys();
      const { error } = await admin.rpc("set_push_config", {
        p_public: keys.publicKey, p_private: keys.privateKey, p_subject: SUBJECT,
      });
      if (error) throw error;
      ({ data: cfg } = await admin.rpc("get_push_config")); // another call may have won the race
    }
    return json({ public: cfg.vapid_public });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
