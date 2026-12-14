# 1200 Hairstudio Supabase Auth emails

Only two self-contained Dashboard HTML templates are supported:

| Template | Native flow | Required variables |
| --- | --- | --- |
| `confirm-signup.html` | Native six-digit signup OTP, verified server-side with `verifyOtp({email,token,type:'signup'})` | `{{ .Token }}`, `{{ .SiteURL }}` |
| `reset-password.html` | Native six-digit recovery OTP, verified server-side with `verifyOtp({email,token,type:'recovery'})` | `{{ .Token }}`, `{{ .SiteURL }}` |

Signup now uses a code-only confirmation body; follow [unified-signup.md](../../../docs/unified-signup.md) for its coordinated deployment, pause and activation. Recovery behavior and HTML are unchanged by that work. Neither body includes a private verification link, CTA, fallback URL or same-browser instruction. Both bodies retain the existing charcoal/gold branding and account-metadata bilingual strategy (`.Data.preferred_locale`). Gmail API transactional/marketing email code and SMTP settings are unrelated and unchanged.

The exact Recovery subject is:

```text
{{ if eq .Data.preferred_locale "en" }}Your recovery code | 1200 Hairstudio{{ else }}Dein Bestätigungscode | 1200 Hairstudio{{ end }}
```

Install the complete `reset-password.html` body only through the coordinated manual procedure in [password-recovery-otp.md](../../../docs/password-recovery-otp.md). The HTML states a ten-minute expiry, so hosted Email OTP expiration must be 600 seconds and length must be six digits. That expiry also affects other email Auth token flows, including signup confirmation; review before changing it. `supabase/config.toml` configures local Supabase only, not the hosted project.

Do not upload the OTP-only email while production still has the old link-only UI. Stage the OTP application with `AUTH_RECOVERY_OTP_ENABLED=false`, apply the incremental SQL/key/settings/template manually, then enable it and redeploy/restart as documented. No script here saves hosted templates or sends emails.

Validate and generate safe bilingual previews:

```sh
node scripts/validate-auth-email-templates.mjs
node scripts/validate-auth-email-templates.mjs --preview-dir /absolute/path/outside/repository
```

Previews use the synthetic code `012345` and example.invalid URLs. They are not real credentials. Verify both mobile and desktop previews. Gmail, Outlook, Apple Mail and actual SMTP delivery still need an authorized real-inbox check after coordinated setup.
