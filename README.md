# OmniConnect: Facebook, Instagram and WhatsApp inbox prototype

Technical assessment for Creativex (ref CXT-HR-TA-2026-01). It's a multi-tenant social inbox with direct one-click channel login, built on React 19 + TypeScript and Supabase (Auth, Postgres with RLS, Realtime and Edge Functions), and self-hosted in Docker and deployed by GitHub Actions.

- **Live app:** https://omniconnect.sahanweerakkody.me (reviewer credentials are in the submission email)
- **Demo video:** link in the submission email
- **Technical proposal:** [TECHNICAL_PROPOSAL.md](TECHNICAL_PROPOSAL.md)
- **Setup and deployment:** [docs/SETUP.md](docs/SETUP.md)

## What it does

| Requirement | Where |
|---|---|
| Email/password + "Continue with Facebook" sign-in | `src/features/auth` |
| Workspaces, isolated by RLS, with Admin / Marketing / Support Agent / Analyst roles | `supabase/migrations/…0001`, `…0002` |
| App sign-in kept separate from business channel authorization | Login page vs Channels page; `auth.users` vs `connected_accounts` |
| **Connect with Facebook**: OAuth code exchanged in an Edge Function, long-lived token, `/me/accounts`, explicit Page confirmation | `channel-oauth-start`, `channel-oauth-callback`, `channel-connect` |
| **Connect with Instagram**: professional accounts discovered through managed Pages | Same functions, Instagram scopes |
| **Connect WhatsApp via Meta**: Embedded Signup (`FB.login` + `config_id`, `response_type: 'code'`), WABA and phone validated against Graph | `src/features/channels/embeddedSignup.ts`, `whatsapp-connect` |
| Clearly labeled **Meta sandbox test number** fallback | `whatsapp-connect` `action: 'sandbox'` |
| Overview dashboard: volume, response time, channel and status charts (RLS-scoped) | `workspace_overview` SQL, `src/features/overview` |
| Sync and display comments and DMs, with replies | `channel-sync`, `meta-webhook`, `send-reply`, `src/features/inbox` |
| Single-use, hashed, 10-minute OAuth state | `oauth_states`, `_shared/channels.ts` |
| Raw-body `x-hub-signature-256` check (timing-safe), duplicate-proof ingestion | `meta-webhook`, `UNIQUE(account_id, external_message_id)` |
| 24-hour window, confirmation dialog, `operation_id` idempotency, `uncertain` instead of resend | `begin_send` / `complete_send` SQL, `send-reply`, `ConversationView` |
| Tokens never reach the client: encrypted (AES-256-GCM) and in a table with no client grants | `channel_credentials`, `_shared/crypto.ts` |
| Data deletion callback, privacy and terms pages | `meta-data-deletion`, `src/pages/PublicPages.tsx` |

## Project layout

```
src/                       React SPA (features: auth, workspaces, channels, inbox, members)
supabase/migrations/       schema, RLS, RPCs (the security boundary)
supabase/functions/        Deno Edge Functions + _shared (crypto, graph client, webhook parser)
tests/db/                  RLS and reply-safety tests on real Postgres (PGlite)
tests/unit/                signature, encryption, Graph error handling, webhook parsing
Dockerfile                 nginx container for VPS hosting (CSP and security headers)
TECHNICAL_PROPOSAL.md      the six required architecture and migration sections
docs/SETUP.md              Meta, Supabase and VPS setup guide
```

## Running checks

```bash
npm ci
npm run check      # tsc + vitest (51 tests incl. RLS) + deno check of all Edge Functions
```

## Security notes

- No secrets are committed. `.env.example` files list every variable, and CI runs gitleaks.
- `META_APP_SECRET`, `META_VERIFY_TOKEN`, the encryption keys and all access tokens exist only as Edge Function secrets or encrypted rows. The frontend build contains only the Supabase URL and publishable key.
- Every Graph call sends `appsecret_proof`.

## Known limitations (prototype)

- In Meta Development mode, only users with an app role can complete the dialogs. Reviewers need a Tester role, or can use the demo video.
- Media: inbound images, video, voice notes, documents and stickers are stored in a private bucket and shown inline; replies can attach one photo, video, audio file or document within each platform's limits (comment replies are text only; stickers cannot be sent).
- WhatsApp has no history API, so WhatsApp conversations appear from the first webhook onwards.
- Outside the 24-hour window, approved message templates would be required. These are planned and not implemented.

## License

All rights reserved. This code is shared for evaluation only (see [LICENSE](LICENSE)).
