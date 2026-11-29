-- Inbound media: files are copied into a private bucket; messages keep only metadata and the storage path.
alter table public.messages add column attachments jsonb not null default '[]';

-- Storage parts run only where Supabase Storage exists (not in the PGlite test database).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit)
    values ('message-media', 'message-media', false, 26214400)
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

    -- Path layout: <workspace_id>/<conversation_id>/<file>. Readable only by people who can read that conversation.
    execute $policy$
      create policy message_media_read on storage.objects
        for select to authenticated
        using (
          bucket_id = 'message-media'
          and (storage.foldername(name))[2] ~ '^[0-9a-f-]{36}$'
          and private.can_read_conversation_id(((storage.foldername(name))[2])::uuid)
        )
    $policy$;
  end if;
end;
$$;
