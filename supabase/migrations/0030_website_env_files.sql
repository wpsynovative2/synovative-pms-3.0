-- 0030_website_env_files.sql
--
-- A website's environment file (.env / .env.local): the keys a coded site runs
-- on - database passwords, API keys, mail and payment credentials. Kept beside
-- the site's logins, for the same people, and encrypted with Supabase Vault.
--
-- * website_env_files holds what may be listed: the file's name in the
--   project, its size, how many variables it sets, a note, who uploaded it and
--   when. The contents are a Vault secret (secret_id), encrypted at rest with
--   a key Supabase keeps outside the database, so a dump or backup of the
--   tables never holds them in the clear. secret_id itself is not granted.
-- * Only can_see_website_passwords() (Super Admin, Admin, Website Developers)
--   sees the rows, uploads (save_website_env_file) or reads a file back
--   (reveal_website_env_file). Every read - shown on screen or downloaded - is
--   logged in website_env_reveals, as reveal_website_password() logs
--   passwords; Super Admin and Admin read that log.
-- * An upload never overwrites: each is a new version, and the newest is the
--   current file. A site keeps its five newest; older ones are deleted, and a
--   deleted version - pruned, deleted by hand, or with its website - takes its
--   Vault secret with it (drop_website_env_secret).
--
-- Vault ships enabled on Supabase. The check at the end stores, reads and
-- deletes a secret as this migration's role, which owns the functions below;
-- if Vault is missing or that role may not use it, the whole migration fails
-- and changes nothing.
--
-- The app may be deployed before this runs: until then the Websites page shows
-- no environment files, and an upload says this migration is needed.
--
-- Mirrors WebsiteEnvFile in lib/types.ts; countEnvVariables /
-- ENV_FILE_MAX_BYTES / ENV_FILE_VERSIONS in lib/env-files.ts;
-- canSeeWebsitePasswords; and the Environment file section of the website
-- drawer (EnvFiles).

create extension if not exists supabase_vault with schema vault;

-- ------------------------------------------------------------ tables ----

create table website_env_files (
  id             uuid        not null default gen_random_uuid(),
  website_id     uuid        not null,
  file_name      text        not null default '.env.local',
  secret_id      uuid        not null,
  size_bytes     integer     not null,
  variable_count integer     not null default 0,
  note           text        not null default '',
  uploaded_by    uuid        default auth.uid(),
  uploaded_at    timestamptz not null default now(),
  constraint website_env_files_pkey primary key (id),
  constraint website_env_files_secret_key unique (secret_id),
  constraint website_env_files_website_id_fkey
    foreign key (website_id) references websites(id) on delete cascade,
  constraint website_env_files_uploaded_by_fkey
    foreign key (uploaded_by) references profiles(id) on delete set null,
  constraint website_env_files_name_check check (char_length(file_name) between 1 and 100),
  constraint website_env_files_note_check check (char_length(note) <= 500)
);
create index website_env_files_site_idx on website_env_files (website_id, uploaded_at desc);

comment on table website_env_files is
  'A website''s environment file, one row per uploaded version; the newest is current. Contents are a Vault secret, read through reveal_website_env_file() (0030).';
comment on column website_env_files.file_name is
  'What the file is called in the site''s project: .env.local, .env, .env.production, ...';
comment on column website_env_files.secret_id is
  'The vault.secrets row holding the contents. Not selectable by app users.';

-- Who read which file, and how. Kept when the version is pruned, so the record
-- of a read outlives the file; goes with the website.
create table website_env_reveals (
  id          uuid        not null default gen_random_uuid(),
  env_file_id uuid,
  website_id  uuid        not null,
  profile_id  uuid,
  action      text        not null,
  revealed_at timestamptz not null default now(),
  constraint website_env_reveals_pkey primary key (id),
  constraint website_env_reveals_env_file_id_fkey
    foreign key (env_file_id) references website_env_files(id) on delete set null,
  constraint website_env_reveals_website_id_fkey
    foreign key (website_id) references websites(id) on delete cascade,
  constraint website_env_reveals_profile_id_fkey
    foreign key (profile_id) references profiles(id) on delete set null,
  constraint website_env_reveals_action_check check (action = any (array['view', 'download']))
);
create index website_env_reveals_site_idx on website_env_reveals (website_id, revealed_at desc);

-- --------------------------------------------------------- functions ----

-- How many variables a file sets: lines of NAME=value, optionally after
-- `export`. For show only. Mirrors countEnvVariables in lib/types.ts.
create or replace function env_variable_count(p_content text)
 returns integer
 language sql
 immutable
 set search_path to 'public'
as $function$
  select count(*)::integer
    from regexp_split_to_table(coalesce(p_content, ''), E'\\r?\\n') as l(line)
   where line ~ '^\s*(export\s+)?[A-Za-z_][A-Za-z0-9_.]*\s*=';
$function$;

-- Uploads a new version of a site's environment file and returns its id. The
-- browser names the id, so the row it shows at once is the one saved.
create or replace function save_website_env_file(
  p_id uuid,
  p_website_id uuid,
  p_file_name text,
  p_content text,
  p_note text default ''
)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_id     uuid := coalesce(p_id, gen_random_uuid());
  v_site   text;
  v_name   text;
  v_secret uuid;
begin
  if not can_see_website_passwords() then
    raise exception 'Only a Super Admin, Admin or Website Developer can keep environment files.'
      using errcode = '42501';
  end if;
  select name into v_site from websites where id = p_website_id;
  if not found then
    raise exception 'That website no longer exists.' using errcode = 'P0002';
  end if;
  if p_content is null or btrim(p_content, E' \t\r\n') = '' then
    raise exception 'The environment file is empty.' using errcode = '22023';
  end if;
  if octet_length(p_content) > 65536 then
    raise exception 'An environment file can be at most 64 KB.' using errcode = '22023';
  end if;

  -- A name, not a path: no folders, no control characters.
  v_name := left(btrim(regexp_replace(coalesce(p_file_name, ''), '[[:cntrl:]/\\]', '', 'g')), 100);
  if v_name = '' then
    v_name := '.env.local';
  end if;

  v_secret := vault.create_secret(
    p_content,
    'website_env:' || v_id,
    'PMS environment file ' || v_name || ' for ' || v_site
  );

  insert into website_env_files
    (id, website_id, file_name, secret_id, size_bytes, variable_count, note, uploaded_by)
  values (
    v_id, p_website_id, v_name, v_secret, octet_length(p_content),
    env_variable_count(p_content), left(btrim(coalesce(p_note, '')), 500), auth.uid()
  );

  -- Five versions a site; the trigger below drops each pruned one's secret.
  delete from website_env_files f
   where f.website_id = p_website_id
     and f.id not in (
       select k.id from website_env_files k
        where k.website_id = p_website_id
        order by k.uploaded_at desc, k.id desc
        limit 5
     );

  return v_id;
end;
$function$;

-- A version's contents, for showing ('view') or saving to disk ('download').
-- Each call is logged.
create or replace function reveal_website_env_file(p_id uuid, p_action text default 'view')
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_site    uuid;
  v_content text;
begin
  if not can_see_website_passwords() then
    raise exception 'Only a Super Admin, Admin or Website Developer can see environment files.'
      using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('view', 'download') then
    raise exception 'Unknown action %.', p_action using errcode = '22023';
  end if;
  select f.website_id, s.decrypted_secret
    into v_site, v_content
    from website_env_files f
    join vault.decrypted_secrets s on s.id = f.secret_id
   where f.id = p_id;
  if not found then
    raise exception 'That environment file no longer exists.' using errcode = 'P0002';
  end if;
  if v_content is null then
    raise exception 'Vault could not decrypt that environment file.' using errcode = 'XX000';
  end if;
  insert into website_env_reveals (env_file_id, website_id, profile_id, action)
  values (p_id, v_site, auth.uid(), p_action);
  return v_content;
end;
$function$;

-- A version leaving, however it goes, takes its secret with it.
create or replace function drop_website_env_secret()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  delete from vault.secrets where id = old.secret_id;
  return null;
end;
$function$;

create trigger website_env_files_drop_secret
  after delete on website_env_files
  for each row execute function drop_website_env_secret();

-- --------------------------------------------------------------- RLS ----

alter table website_env_files enable row level security;
alter table website_env_reveals enable row level security;

create policy website_env_files_read on website_env_files for select to authenticated
  using ((select can_see_website_passwords()));
-- A version is deleted by hand from the drawer; uploads go through
-- save_website_env_file(), and nothing edits a version in place.
create policy website_env_files_delete on website_env_files for delete to authenticated
  using ((select can_see_website_passwords()));

-- Who read which file: for the same people who read the password log.
create policy website_env_reveals_read on website_env_reveals for select to authenticated
  using ((select (auth_role() = any (array['super_admin'::app_role, 'admin'::app_role]))));

revoke all on website_env_files, website_env_reveals from anon, authenticated;
grant select (id, website_id, file_name, size_bytes, variable_count, note, uploaded_by, uploaded_at)
  on website_env_files to authenticated;
grant delete on website_env_files to authenticated;
grant select on website_env_reveals to authenticated;

revoke all on function save_website_env_file(uuid, uuid, text, text, text) from public, anon;
revoke all on function reveal_website_env_file(uuid, text) from public, anon;
revoke all on function drop_website_env_secret() from public, anon, authenticated;
grant execute on function save_website_env_file(uuid, uuid, text, text, text) to authenticated;
grant execute on function reveal_website_env_file(uuid, text) to authenticated;

-- ------------------------------------------------------- Vault check ----

-- Everything above relies on this role storing, decrypting and deleting a
-- Vault secret. Prove it now, so a project without Vault fails here rather
-- than at someone's first upload.
do $check$
declare
  v_id   uuid;
  v_text text;
begin
  v_id := vault.create_secret('pms vault check', 'pms_vault_check:' || gen_random_uuid());
  select decrypted_secret into v_text from vault.decrypted_secrets where id = v_id;
  if v_text is distinct from 'pms vault check' then
    raise exception 'Supabase Vault did not return the secret it was given.';
  end if;
  delete from vault.secrets where id = v_id;
end;
$check$;
