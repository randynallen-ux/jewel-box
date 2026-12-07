-- add_piece failed for any tag that didn't exist yet: the tag was made inside
-- the same INSERT that linked it, and the piece_tags security check reads a
-- snapshot taken before that tag existed. Make the tag first, then link it.
create or replace function public.add_piece(p_name text, p_tags text[] default '{}', p_from_wish uuid default null) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  pid uuid;
  w public.wish_items;
  t text;
  tid uuid;
begin
  if p_from_wish is not null then
    select * into w from public.wish_items where id = p_from_wish and owner_id = (select auth.uid());
    if not found then raise exception 'not_found'; end if;
  end if;
  insert into public.pieces (name, link, store_description)
  values (regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'), w.link, w.description)
  returning id into pid;
  foreach t in array coalesce(p_tags, '{}'::text[]) loop
    tid := public.tag_id_for(t);
    insert into public.piece_tags (piece_id, tag_id) values (pid, tid) on conflict do nothing;
  end loop;
  if p_from_wish is not null then
    delete from public.wish_items where id = p_from_wish;
  end if;
  return pid;
end $$;
