-- Security advisor: functions that run with the owner's rights (security
-- definer) should not be callable through the web API. The real work moves to
-- the private schema, which the API doesn't serve; the public names stay as
-- plain wrappers so the row-level security policies don't change.

grant usage on schema private to authenticated;
revoke all on all tables in schema private from public, anon, authenticated;

create function private.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = (select auth.uid())
$$;
create function private.owner_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.profiles where role = 'owner'
$$;

create function private.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.my_role() is null then raise exception 'not_allowed'; end if;
  if p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000 then raise exception 'bad_endpoint'; end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, (select auth.uid()), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
end $$;

revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.my_role(), private.owner_id(), private.save_push_subscription(text, text, text) to authenticated;

create or replace function public.my_role() returns text
language sql stable security invoker set search_path = '' as $$ select private.my_role() $$;
create or replace function public.is_owner() returns boolean
language sql stable security invoker set search_path = '' as $$ select coalesce(private.my_role() = 'owner', false) $$;
create or replace function public.is_member() returns boolean
language sql stable security invoker set search_path = '' as $$ select private.my_role() is not null $$;
create or replace function public.owner_id() returns uuid
language sql stable security invoker set search_path = '' as $$ select private.owner_id() $$;
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language sql security invoker set search_path = '' as $$ select private.save_push_subscription(p_endpoint, p_p256dh, p_auth) $$;

-- The invite list is for the server only. Say so, rather than leave it to "no policy".
create policy "server only" on public.allowed_members for all to anon, authenticated using (false) with check (false);
