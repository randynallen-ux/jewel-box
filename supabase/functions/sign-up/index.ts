// Creates a login for someone on the invite list. Usernames become an address
// on the reserved .invalid domain, which never receives mail, so the login is
// made already confirmed. Deployed with verify_jwt off: nobody is signed in yet.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const EMAIL = /^[a-z0-9._-]{2,30}@jewelbox\.invalid$|^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  try {
    const { email, password } = await req.json();
    const e = String(email ?? "").trim().toLowerCase();
    if (e.length > 200 || !EMAIL.test(e)) return json({ error: "bad_username" }, 400);
    if (typeof password !== "string" || password.length < 8 || password.length > 72) {
      return json({ error: "weak_password" }, 400);
    }

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: invite, error: inviteErr } = await admin
      .from("allowed_members").select("email").eq("email", e).maybeSingle();
    if (inviteErr) throw inviteErr;
    if (!invite) return json({ error: "not_invited" }, 403);

    const { error } = await admin.auth.admin.createUser({ email: e, password, email_confirm: true });
    if (error) {
      if (/already|registered|exists/i.test(error.message)) return json({ error: "already_registered" }, 409);
      console.error("createUser failed", error.message);
      return json({ error: "server_error" }, 500);
    }
    return json({ ok: true });
  } catch (err) {
    console.error(err);
    return json({ error: "server_error" }, 500);
  }
});
