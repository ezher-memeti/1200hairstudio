-- OPERATOR-APPLIED ONLY. Retain an encrypted copy of the EXISTING management token.
-- No new credential, route, token rotation, historical backfill or queue replay.
begin;
alter table public.appointments add column encrypted_manage_token text;
comment on column public.appointments.encrypted_manage_token is
 'Server-encrypted original booking credential. Authorization still uses manage_token_hash. Never expose in logs/history.';
notify pgrst,'reload schema';
commit;
