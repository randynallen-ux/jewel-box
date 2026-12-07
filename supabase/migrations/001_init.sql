-- Brooke's Jewel Box schema: invite-only logins, pieces and tags, sets and
-- piercing slots, wish list, suggestions, push.
--
-- Two roles: 'owner' (Brooke, owns every piece of data) and 'helper' (Randy,
-- reads her collection and wish list, sends suggestions).

-- ---------- invite list & profiles ----------
create table public.allowed_members (
  email text primary key check (email = lower(email)),
  role text not null check (role in ('owner', 'helper')),
  display_name text not null check (char_length(display_name) between 1 and 40)
);
create unique index allowed_one_owner on public.allowed_members (role) where role = 'owner';
alter table public.allowed_members enable row level security; -- no policies: not readable via the API

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'helper')),
  display_name text not null,
  created_at timestamptz not null default now()
);
create unique index profiles_one_owner on public.profiles (role) where role = 'owner';
alter table public.profiles enable row level security;

-- Sign-ups are blocked unless the email is on the invite list.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m public.allowed_members;
begin
  select * into m from public.allowed_members where email = lower(new.email);
  if not found then
    raise exception 'not_invited';
  end if;
  insert into public.profiles (id, role, display_name) values (new.id, m.role, m.display_name);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = (select auth.uid())
$$;
create function public.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() = 'owner', false)
$$;
create function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.my_role() is not null
$$;
create function public.owner_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.profiles where role = 'owner'
$$;

create policy "members see profiles" on public.profiles
  for select to authenticated using ((select public.is_member()));

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

-- ---------- collection: pieces and tags (owner writes, members read) ----------
create table public.pieces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120 and name = btrim(name)),
  link text check (link ~ '^https?://' and char_length(link) <= 2000),
  store_description text check (char_length(store_description) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index pieces_owner_idx on public.pieces (owner_id);
create trigger pieces_touch before update on public.pieces
  for each row execute function public.touch_updated_at();

create table public.tags (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40 and name = btrim(name)),
  created_at timestamptz not null default now()
);
-- "Gold" and "gold" are the same tag.
create unique index tags_owner_name on public.tags (owner_id, lower(name));

create table public.piece_tags (
  piece_id uuid not null references public.pieces (id) on delete cascade,
  tag_id uuid not null references public.tags (id) on delete cascade,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  primary key (piece_id, tag_id)
);
create index piece_tags_tag_idx on public.piece_tags (tag_id);
create index piece_tags_owner_idx on public.piece_tags (owner_id);

-- ---------- suggestions (helper sends, owner decides) ----------
create table public.suggestions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  from_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120 and name = btrim(name)),
  link text check (link ~ '^https?://' and char_length(link) <= 2000),
  note text check (char_length(note) <= 500),
  description text check (char_length(description) <= 2000),
  status text not null default 'new' check (status in ('new', 'added', 'dismissed')),
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index suggestions_owner_idx on public.suggestions (owner_id, status);
create index suggestions_from_idx on public.suggestions (from_id);

-- ---------- wish list (owner writes, members read) ----------
create table public.wish_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120 and name = btrim(name)),
  link text check (link ~ '^https?://' and char_length(link) <= 2000),
  description text check (char_length(description) <= 2000),
  note text check (char_length(note) <= 500), -- Randy's note, when it came from a suggestion
  from_suggestion uuid references public.suggestions (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index wish_owner_idx on public.wish_items (owner_id);
create index wish_from_suggestion_idx on public.wish_items (from_suggestion);
create trigger wish_touch before update on public.wish_items
  for each row execute function public.touch_updated_at();

-- ---------- sets and piercings (owner only) ----------
create table public.sets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80 and name = btrim(name)),
  created_at timestamptz not null default now()
);
create unique index sets_owner_name on public.sets (owner_id, lower(name));

create table public.set_pieces (
  set_id uuid not null references public.sets (id) on delete cascade,
  piece_id uuid not null references public.pieces (id) on delete cascade,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (set_id, piece_id)
);
create index set_pieces_piece_idx on public.set_pieces (piece_id);
create index set_pieces_owner_idx on public.set_pieces (owner_id);

create table public.piercings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  side text not null check (side in ('left', 'right', 'other')),
  place text not null check (char_length(place) between 1 and 40 and place = btrim(place)),
  created_at timestamptz not null default now()
);
create index piercings_owner_idx on public.piercings (owner_id);

create table public.set_slots (
  set_id uuid not null references public.sets (id) on delete cascade,
  piercing_id uuid not null references public.piercings (id) on delete cascade,
  piece_id uuid not null references public.pieces (id) on delete cascade,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  primary key (set_id, piercing_id)
);
create index set_slots_piece_idx on public.set_slots (piece_id);
create index set_slots_piercing_idx on public.set_slots (piercing_id);
create index set_slots_owner_idx on public.set_slots (owner_id);

-- A piece may fill two slots in one set (a pair), never more. A piece put in a
-- slot leaves the set's other pieces, so it is never in the set twice.
create function public.set_slots_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (select count(*) from public.set_slots s
      where s.set_id = new.set_id and s.piece_id = new.piece_id and s.piercing_id <> new.piercing_id) >= 2 then
    raise exception 'pair_limit';
  end if;
  delete from public.set_pieces where set_id = new.set_id and piece_id = new.piece_id;
  return new;
end $$;
create trigger set_slots_rules before insert or update on public.set_slots
  for each row execute function public.set_slots_rules();

create function public.set_pieces_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.set_slots s where s.set_id = new.set_id and s.piece_id = new.piece_id) then
    raise exception 'in_slot';
  end if;
  return new;
end $$;
create trigger set_pieces_rules before insert on public.set_pieces
  for each row execute function public.set_pieces_rules();

-- ---------- row-level security ----------
alter table public.pieces enable row level security;
alter table public.tags enable row level security;
alter table public.piece_tags enable row level security;
alter table public.wish_items enable row level security;
alter table public.sets enable row level security;
alter table public.set_pieces enable row level security;
alter table public.piercings enable row level security;
alter table public.set_slots enable row level security;
alter table public.suggestions enable row level security;

-- Collection, tags and wish list: every member reads, only the owner writes.
create policy "members read pieces" on public.pieces for select to authenticated using ((select public.is_member()));
create policy "owner adds pieces" on public.pieces for insert to authenticated with check (owner_id = (select auth.uid()) and (select public.is_owner()));
create policy "owner edits pieces" on public.pieces for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "owner removes pieces" on public.pieces for delete to authenticated using (owner_id = (select auth.uid()));

create policy "members read tags" on public.tags for select to authenticated using ((select public.is_member()));
create policy "owner adds tags" on public.tags for insert to authenticated with check (owner_id = (select auth.uid()) and (select public.is_owner()));
create policy "owner edits tags" on public.tags for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "owner removes tags" on public.tags for delete to authenticated using (owner_id = (select auth.uid()));

create policy "members read piece tags" on public.piece_tags for select to authenticated using ((select public.is_member()));
create policy "owner tags pieces" on public.piece_tags for insert to authenticated with check (
  owner_id = (select auth.uid()) and (select public.is_owner())
  and exists (select 1 from public.pieces p where p.id = piece_id and p.owner_id = (select auth.uid()))
  and exists (select 1 from public.tags t where t.id = tag_id and t.owner_id = (select auth.uid())));
create policy "owner untags pieces" on public.piece_tags for delete to authenticated using (owner_id = (select auth.uid()));

create policy "members read wish list" on public.wish_items for select to authenticated using ((select public.is_member()));
create policy "owner adds wishes" on public.wish_items for insert to authenticated with check (owner_id = (select auth.uid()) and (select public.is_owner()));
create policy "owner edits wishes" on public.wish_items for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "owner removes wishes" on public.wish_items for delete to authenticated using (owner_id = (select auth.uid()));

-- Sets and piercings: the owner only.
create policy "owner sets" on public.sets for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()) and (select public.is_owner()));
create policy "owner set pieces" on public.set_pieces for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()) and (select public.is_owner())
    and exists (select 1 from public.sets s where s.id = set_id and s.owner_id = (select auth.uid()))
    and exists (select 1 from public.pieces p where p.id = piece_id and p.owner_id = (select auth.uid())));
create policy "owner piercings" on public.piercings for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()) and (select public.is_owner()));
create policy "owner set slots" on public.set_slots for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()) and (select public.is_owner())
    and exists (select 1 from public.sets s where s.id = set_id and s.owner_id = (select auth.uid()))
    and exists (select 1 from public.piercings x where x.id = piercing_id and x.owner_id = (select auth.uid()))
    and exists (select 1 from public.pieces p where p.id = piece_id and p.owner_id = (select auth.uid())));

-- Suggestions: the helper sends and sees his own; the owner sees hers and decides.
create policy "sender and owner see suggestions" on public.suggestions for select to authenticated
  using (owner_id = (select auth.uid()) or from_id = (select auth.uid()));
create policy "helper sends suggestions" on public.suggestions for insert to authenticated
  with check (from_id = (select auth.uid()) and (select public.my_role()) = 'helper');
create policy "owner decides suggestions" on public.suggestions for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- New suggestions always start clean and go to the owner.
create function public.suggestions_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.from_id := (select auth.uid());
  new.owner_id := public.owner_id();
  if new.owner_id is null then raise exception 'no_owner'; end if;
  new.status := 'new';
  new.notified_at := null;
  new.decided_at := null;
  new.created_at := now();
  return new;
end $$;
create trigger suggestions_insert_guard before insert on public.suggestions
  for each row execute function public.suggestions_before_insert();

-- Only the status moves (new -> added or dismissed), and notified_at is set once.
create function public.suggestions_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.owner_id <> old.owner_id or new.from_id <> old.from_id or new.name <> old.name
     or new.link is distinct from old.link or new.note is distinct from old.note
     or new.description is distinct from old.description or new.created_at <> old.created_at then
    raise exception 'suggestion_locked';
  end if;
  if new.status <> old.status then
    if old.status <> 'new' or new.status not in ('added', 'dismissed') then raise exception 'already_decided'; end if;
    new.decided_at := now();
  else
    new.decided_at := old.decided_at;
  end if;
  if new.notified_at is distinct from old.notified_at and old.notified_at is not null then
    new.notified_at := old.notified_at;
  end if;
  return new;
end $$;
create trigger suggestions_update_guard before update on public.suggestions
  for each row execute function public.suggestions_before_update();

-- ---------- functions the app calls ----------

-- Finds the owner's tag with this name (ignoring capitals), or makes it.
create function public.tag_id_for(p_name text) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  n text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  t uuid;
begin
  if n = '' then raise exception 'empty_tag'; end if;
  if char_length(n) > 40 then raise exception 'tag_too_long'; end if;
  select id into t from public.tags where owner_id = (select auth.uid()) and lower(name) = lower(n);
  if t is null then
    insert into public.tags (name) values (n) on conflict do nothing returning id into t;
    if t is null then
      select id into t from public.tags where owner_id = (select auth.uid()) and lower(name) = lower(n);
    end if;
  end if;
  return t;
end $$;

-- Adds a piece with its tags in one step. With p_from_wish, the wish list item
-- becomes the piece: its link and description are kept and the item leaves the list.
create function public.add_piece(p_name text, p_tags text[] default '{}', p_from_wish uuid default null) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  pid uuid;
  w public.wish_items;
  t text;
begin
  if p_from_wish is not null then
    select * into w from public.wish_items where id = p_from_wish and owner_id = (select auth.uid());
    if not found then raise exception 'not_found'; end if;
  end if;
  insert into public.pieces (name, link, store_description)
  values (regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'), w.link, w.description)
  returning id into pid;
  foreach t in array coalesce(p_tags, '{}'::text[]) loop
    insert into public.piece_tags (piece_id, tag_id) values (pid, public.tag_id_for(t)) on conflict do nothing;
  end loop;
  if p_from_wish is not null then
    delete from public.wish_items where id = p_from_wish;
  end if;
  return pid;
end $$;

create function public.add_tag(p_piece uuid, p_name text) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare t uuid := public.tag_id_for(p_name);
begin
  insert into public.piece_tags (piece_id, tag_id) values (p_piece, t) on conflict do nothing;
  return t;
end $$;

-- Renames a tag on every piece. Renaming it to a tag that already exists merges the two.
create function public.rename_tag(p_id uuid, p_name text) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  n text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  other uuid;
begin
  if n = '' then raise exception 'empty_tag'; end if;
  if char_length(n) > 40 then raise exception 'tag_too_long'; end if;
  perform 1 from public.tags where id = p_id and owner_id = (select auth.uid());
  if not found then raise exception 'not_found'; end if;
  select id into other from public.tags
    where owner_id = (select auth.uid()) and lower(name) = lower(n) and id <> p_id;
  if other is null then
    update public.tags set name = n where id = p_id;
    return p_id;
  end if;
  insert into public.piece_tags (piece_id, tag_id)
    select piece_id, other from public.piece_tags where tag_id = p_id
    on conflict do nothing;
  delete from public.tags where id = p_id;
  return other;
end $$;

-- Moves a suggestion onto the wish list, with its link, description and note.
create function public.accept_suggestion(p_id uuid) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  s public.suggestions;
  w uuid;
begin
  select * into s from public.suggestions where id = p_id and owner_id = (select auth.uid()) for update;
  if not found then raise exception 'not_found'; end if;
  if s.status <> 'new' then raise exception 'already_decided'; end if;
  insert into public.wish_items (name, link, description, note, from_suggestion)
  values (s.name, s.link, s.description, s.note, s.id)
  returning id into w;
  update public.suggestions set status = 'added' where id = p_id;
  return w;
end $$;

-- Keep-awake ping for the scheduled GitHub workflow. Reads nothing private.
create function public.ping() returns int
language sql stable set search_path = '' as $$ select 1 $$;

-- ---------- push notifications ----------
create table public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index push_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
create policy "own push subscriptions" on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
create policy "remove own push subscriptions" on public.push_subscriptions
  for delete to authenticated using (user_id = (select auth.uid()));

-- Saves this device for the signed-in person (takes it over if someone else used this phone before).
create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member() then raise exception 'not_allowed'; end if;
  if p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000 then raise exception 'bad_endpoint'; end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, (select auth.uid()), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
end $$;

-- VAPID keys live outside the API-exposed schema. The push-key edge function
-- makes them on first use, so the private key never leaves the server.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table private.config (key text primary key, value text not null);

create function public.get_push_config() returns json
language sql stable security definer set search_path = '' as $$
  select json_object_agg(key, value) from private.config where key in ('vapid_public', 'vapid_private', 'vapid_subject')
$$;
create function public.set_push_config(p_public text, p_private text, p_subject text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.config (key, value) values
    ('vapid_public', p_public), ('vapid_private', p_private), ('vapid_subject', p_subject)
  on conflict (key) do nothing;
end $$;

-- ---------- live updates ----------
alter publication supabase_realtime add table
  public.suggestions, public.pieces, public.tags, public.piece_tags, public.wish_items;

-- ---------- lock-down ----------
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.my_role(), public.is_owner(), public.is_member(), public.owner_id() to authenticated;
grant execute on function public.tag_id_for(text), public.add_piece(text, text[], uuid), public.add_tag(uuid, text),
  public.rename_tag(uuid, text), public.accept_suggestion(uuid), public.save_push_subscription(text, text, text)
  to authenticated;
grant execute on function public.ping() to anon, authenticated;
grant execute on function public.get_push_config(), public.set_push_config(text, text, text) to service_role;
alter default privileges in schema public revoke execute on functions from public, anon;
