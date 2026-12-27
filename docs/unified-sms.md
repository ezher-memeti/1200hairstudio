# Unified SMS rollout

Apply `202612270001_unified_sms.sql` after `202612260004_series_notifications.sql`, then release the application. No provider or sender configuration change is required. No historical messages are replayed.

The branded `/s/{token}` URL uses the existing random 128-bit SMS preference credential, stored as a SHA-256 hash and accepted only after dispatch for 90 days. Appointment mutations additionally require the primary management hash captured at dispatch to remain current. Expired or revoked management access does not invalidate a still-valid preference credential. Existing `/sms#token` links continue to use the same preference endpoint. Series messages expose customer/phone preferences without requiring login.

The existing preference RPC synchronizes the customer and normalized destination and suppresses pending messages. New preference mutations require confirmation in the UI. Email preferences and booking status are independent.

Production-domain measurements for EN/DE individual templates respectively are confirmation 96/95, reminder 99/94, rescheduling 98/95 and cancellation 96/94 GSM-7 units. Each uses one segment. Previous corresponding values were 248/245, 267/269, 256/248 and 198/206 units, each two segments. Series creation/pause/resume/cancellation/rescheduling measure EN 120/117/118/120/122 and DE 125/123/126/124/125 units for 100 biweekly appointments. Series lengths vary with count. Templates select a compact fallback when necessary and validate the final encoding and length before provider authorization.

Run `node scripts/test-unified-sms.cjs` and the isolated PostgreSQL `scripts/test-unified-sms-db.cjs` with the same PGlite dependency used by the existing database tests. No SMS transport is used. Legacy two-link assertions are updated. Browser tests verify both opt-out dialog choices and explicit re-enabling. See `notification-language-audit.md` for the post-visit extension and measurements.
