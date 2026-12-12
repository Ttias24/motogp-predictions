-- 004: tak för antal spelare via den delade länken + privat säkerhetskopia av allt.
--
-- 1) seasons.max_players: hur många spelare en säsong får ha innan den delade länken
--    slutar ta emot nya ("full"). Admin kan alltid lägga till spelare själv.
-- 2) backup_export(p_key): hela databasen (säsonger, spelare, tips) som JSON, för det
--    dagliga GitHub-jobbet. Kräver en egen nyckel (bara hashen sparas här). Jobbet
--    krypterar resultatet innan det sparas, så kopian kan läsas bara med den privata nyckeln.

-- ---- 1) Tak för den delade länken ----
alter table public.seasons add column if not exists max_players int not null default 500;
alter table public.seasons drop constraint if exists seasons_max_players_check;
alter table public.seasons add constraint seasons_max_players_check check (max_players between 1 and 5000);

create or replace function public.join_season(p_code text, p_name text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  s    public.seasons;
  nm   text := btrim(coalesce(p_name, ''));
  tok  text := encode(extensions.gen_random_bytes(16), 'hex');
begin
  -- Låser säsongen så att två samtidiga anmälningar inte kan passera taket tillsammans.
  select * into s from public.seasons where join_code_hash = public._hash_token(p_code) for update;
  if not found then
    raise exception 'bad_join_code';
  end if;
  if s.opens_at is null or now() < s.opens_at then
    raise exception 'not_open';
  end if;
  if s.closes_at is not null and now() >= s.closes_at then
    raise exception 'closed';
  end if;
  if char_length(nm) < 1 or char_length(nm) > 40 then
    raise exception 'bad_name';
  end if;
  if (select count(*) from public.players where season = s.year) >= s.max_players then
    raise exception 'full';
  end if;
  if exists (select 1 from public.players where season = s.year and lower(name) = lower(nm)) then
    raise exception 'name_taken';
  end if;
  insert into public.players (season, name, token_hash, approved)
  values (s.year, nm, public._hash_token(tok), not s.join_approval);
  return jsonb_build_object('token', tok, 'name', nm, 'season', s.year, 'approved', not s.join_approval);
end;
$$;

-- ---- 2) Privat säkerhetskopia ----
create table if not exists public.backup_keys (
  id        int primary key default 1 check (id = 1),
  key_hash  text not null
);
alter table public.backup_keys enable row level security;
revoke all on public.backup_keys from anon, authenticated;

create or replace function public.backup_export(p_key text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_key is null or not exists (select 1 from public.backup_keys where key_hash = public._hash_token(p_key)) then
    raise exception 'bad_key';
  end if;
  return jsonb_build_object(
    'format', 1,
    'exportedAt', now(),
    'seasons', coalesce((select jsonb_agg(to_jsonb(s) order by s.year) from public.seasons s), '[]'::jsonb),
    'players', coalesce((select jsonb_agg(to_jsonb(p) order by p.season, p.created_at, p.id) from public.players p), '[]'::jsonb),
    'picks',   coalesce((select jsonb_agg(to_jsonb(k) order by k.player_id) from public.picks k), '[]'::jsonb),
    'admins',  coalesce((select jsonb_agg(to_jsonb(a) order by a.user_id) from public.admins a), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.backup_export(text) from public;
grant execute on function public.backup_export(text) to anon;
