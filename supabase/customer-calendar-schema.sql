-- REFERENCE ONLY: owner-supplied, manually managed schema; NOT a deployment migration.
-- Do not execute this file on an existing installation. Use customer-calendar-functions.sql for additions.
BEGIN;
-- 1. CUSTOMER CALENDAR SETTINGS
CREATE TABLE public.customer_calendar_settings (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), environment TEXT NOT NULL DEFAULT 'production',
 enabled BOOLEAN NOT NULL DEFAULT false, google_enabled BOOLEAN NOT NULL DEFAULT true, apple_enabled BOOLEAN NOT NULL DEFAULT true,
 reminder_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (reminder_minutes IN (0,60,120,720,1440,2880)),
 updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CONSTRAINT customer_calendar_settings_environment_unique UNIQUE(environment)
);
-- 2. CUSTOMER GOOGLE CALENDAR INTEGRATIONS
CREATE TABLE public.customer_calendar_integrations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
 environment TEXT NOT NULL DEFAULT 'production',google_account_identifier TEXT,google_account_email TEXT,oauth_client_hash TEXT,
 google_calendar_id TEXT,google_calendar_name TEXT NOT NULL DEFAULT '1200 HAIRSTUDIO',
 status TEXT NOT NULL DEFAULT 'disconnected' CHECK(status IN ('connecting','connected','paused','reconnect_required','disconnected','error')),
 sync_enabled BOOLEAN NOT NULL DEFAULT false,provision_state TEXT NOT NULL DEFAULT 'none' CHECK(provision_state IN ('none','uncertain','ready')),
 timezone TEXT NOT NULL DEFAULT 'Europe/Zurich' CHECK(timezone='Europe/Zurich'),epoch BIGINT NOT NULL DEFAULT 1,
 last_successful_sync_at TIMESTAMPTZ,last_sync_attempt_at TIMESTAMPTZ,last_error_code TEXT,last_scan_at TIMESTAMPTZ,scan_cursor UUID,
 connected_at TIMESTAMPTZ,disconnected_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customer_calendar_one_active_integration ON public.customer_calendar_integrations(customer_id,environment) WHERE status<>'disconnected';
CREATE INDEX customer_calendar_integrations_customer_idx ON public.customer_calendar_integrations(customer_id,environment);
CREATE INDEX customer_calendar_integrations_status_idx ON public.customer_calendar_integrations(environment,status,sync_enabled);
-- 3. CUSTOMER GOOGLE CALENDAR CREDENTIALS
CREATE TABLE public.customer_calendar_credentials (
 integration_id UUID PRIMARY KEY REFERENCES public.customer_calendar_integrations(id) ON DELETE CASCADE,
 encrypted_refresh_token TEXT NOT NULL,encryption_key_version TEXT NOT NULL DEFAULT 'v1',granted_scopes TEXT[] NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 4. CUSTOMER CALENDAR OAUTH STATES
CREATE TABLE public.customer_calendar_oauth_states (
 state_hash TEXT PRIMARY KEY,integration_id UUID NOT NULL REFERENCES public.customer_calendar_integrations(id) ON DELETE CASCADE,
 customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,authenticated_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
 session_hash TEXT NOT NULL,environment TEXT NOT NULL,encrypted_verifier TEXT NOT NULL,nonce_hash TEXT NOT NULL,epoch BIGINT NOT NULL,return_path TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL DEFAULT(now()+INTERVAL '10 minutes'),consumed_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX customer_calendar_oauth_customer_idx ON public.customer_calendar_oauth_states(customer_id,created_at);
CREATE INDEX customer_calendar_oauth_expiry_idx ON public.customer_calendar_oauth_states(expires_at);
-- 5. CUSTOMER GOOGLE CALENDAR EVENT MAPPINGS
CREATE TABLE public.customer_calendar_event_mappings (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),integration_id UUID NOT NULL REFERENCES public.customer_calendar_integrations(id) ON DELETE CASCADE,
 -- Deliberately no appointment FK: mappings survive hard deletion.
 appointment_id UUID NOT NULL,google_calendar_id TEXT NOT NULL,google_event_id TEXT NOT NULL,
 event_generation INTEGER NOT NULL DEFAULT 1 CHECK(event_generation>0),google_event_etag TEXT,
 sync_status TEXT NOT NULL DEFAULT 'pending' CHECK(sync_status IN ('pending','synced','failed','deleted')),
 last_synced_payload_hash TEXT,last_synced_at TIMESTAMPTZ,last_error_code TEXT,external_deleted_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CONSTRAINT customer_calendar_mapping_appointment_unique UNIQUE(integration_id,appointment_id),
 CONSTRAINT customer_calendar_mapping_event_unique UNIQUE(google_calendar_id,google_event_id)
);
CREATE INDEX customer_calendar_mapping_appointment_idx ON public.customer_calendar_event_mappings(appointment_id);
CREATE INDEX customer_calendar_mapping_status_idx ON public.customer_calendar_event_mappings(integration_id,sync_status);
-- 6. CUSTOMER GOOGLE CALENDAR SYNCHRONIZATION JOBS
CREATE TABLE public.customer_calendar_sync_jobs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),integration_id UUID NOT NULL REFERENCES public.customer_calendar_integrations(id) ON DELETE CASCADE,
 -- Deliberately no appointment FK: deletion jobs survive hard deletion.
 appointment_id UUID NOT NULL,operation TEXT NOT NULL DEFAULT 'reconcile' CHECK(operation IN ('reconcile','delete')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','completed','failed','superseded')),
 revision BIGINT NOT NULL DEFAULT 1 CHECK(revision>0),attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),max_attempts INTEGER NOT NULL DEFAULT 8 CHECK(max_attempts>0),
 available_at TIMESTAMPTZ NOT NULL DEFAULT now(),locked_at TIMESTAMPTZ,locked_by UUID,lease_expires_at TIMESTAMPTZ,last_error_code TEXT,completed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CONSTRAINT customer_calendar_job_unique UNIQUE(integration_id,appointment_id)
);
CREATE INDEX customer_calendar_queue_idx ON public.customer_calendar_sync_jobs(status,available_at);
CREATE INDEX customer_calendar_integration_queue_idx ON public.customer_calendar_sync_jobs(integration_id,status,available_at);
CREATE INDEX customer_calendar_expired_leases_idx ON public.customer_calendar_sync_jobs(lease_expires_at) WHERE status='processing';
CREATE INDEX customer_calendar_job_appointment_idx ON public.customer_calendar_sync_jobs(appointment_id);
-- 7. CUSTOMER APPLE CALENDAR SUBSCRIPTIONS
CREATE TABLE public.customer_calendar_subscriptions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
 environment TEXT NOT NULL DEFAULT 'production',token_hash TEXT NOT NULL UNIQUE,encrypted_token TEXT,encryption_key_version TEXT,
 active BOOLEAN NOT NULL DEFAULT true,revoked_at TIMESTAMPTZ,last_accessed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CONSTRAINT customer_calendar_subscription_revocation_check CHECK(active=false OR revoked_at IS NULL),
 CONSTRAINT customer_calendar_subscription_encryption_check CHECK((encrypted_token IS NULL AND encryption_key_version IS NULL) OR(encrypted_token IS NOT NULL AND encryption_key_version IS NOT NULL))
);
CREATE UNIQUE INDEX customer_calendar_one_active_subscription ON public.customer_calendar_subscriptions(customer_id,environment) WHERE active=true;
CREATE INDEX customer_calendar_subscriptions_customer_idx ON public.customer_calendar_subscriptions(customer_id,environment);
-- 8. ROW LEVEL SECURITY AND TABLE PERMISSIONS
DO $$ DECLARE table_name TEXT;BEGIN
 FOREACH table_name IN ARRAY ARRAY['customer_calendar_settings','customer_calendar_integrations','customer_calendar_credentials','customer_calendar_oauth_states','customer_calendar_event_mappings','customer_calendar_sync_jobs','customer_calendar_subscriptions'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',table_name);
 EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC,anon,authenticated',table_name);
 EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role',table_name);
 END LOOP;
END $$;
COMMIT;
