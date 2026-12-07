// Lets Randy (the helper) set a new password for Brooke (the owner). There is
// no reset email, since usernames have no inbox. Only a helper login can call this.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { password } = await req.json();
    if (typeof password !== "string" || password.length < 8 || password.length > 72) {
      return json({ error: "weak_password" }, 400);
    }
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: "unauthorized" }, 401);

    const { data: profiles } = await admin.from("profiles").select("id, role");
    const me = profiles?.find((p) => p.id === user.id);
    if (me?.role !== "helper") return json({ error: "not_allowed" }, 403);
    const owner = (profiles ?? []).find((p) => p.role === "owner");
    if (!owner) return json({ error: "no_owner_login" }, 400);

    const { error } = await admin.auth.admin.updateUserById(owner.id, { password });
    if (error) {
      console.error("updateUserById failed", error.message);
      return json({ error: "server_error" }, 500);
    }
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
