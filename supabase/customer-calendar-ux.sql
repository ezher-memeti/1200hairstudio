-- MANUAL, ADDITIVE ONLY. Existing tables/functions and administrator Calendar are unchanged.
-- Token creation alone cannot prove Apple device installation. Record only the owner's explicit acknowledgment.
BEGIN;
ALTER TABLE public.customer_calendar_subscriptions
 ADD COLUMN IF NOT EXISTS setup_confirmed_at timestamptz;
COMMENT ON COLUMN public.customer_calendar_subscriptions.setup_confirmed_at IS
 'Owner acknowledgment of completing subscription setup; not device/server installation verification. New/rotated subscriptions default to NULL.';
COMMIT;
