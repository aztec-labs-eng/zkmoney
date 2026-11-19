# @obsidion/auth-web

Static site served at `auth.zk.money` — the production WebAuthn Relying Party (RP) origin. Production passkeys are registered with `rpId = auth.zk.money` (`WEB_PASSKEY_RP_IDS.production` in `packages/core/src/constants/index.ts`), so this host must serve the file browsers fetch to validate related origins. The page itself is intentionally blank.

## `.well-known/webauthn`

`public/.well-known/webauthn` authorizes exactly three production origins to use `auth.zk.money`: `https://auth.zk.money`, `https://wallet.zk.money` and `https://launch.zk.money`. The wallet and campaign use related-origin WebAuthn requests. Staging and previews use `staging.zk.money` through the domain-suffix rule and are excluded from this document. The file has no extension, so `vercel.json` pins `Content-Type: application/json`.

Publish this document before deploying the production wallet, campaign and desktop RP changes. Verify HTTP 200 and `Content-Type: application/json` over public HTTPS, without redirects or authentication. See the [browser RP runbook](../../docs/account/web-passkey-rps.md) for the coordinated rollout and physical-device checks.

## `.well-known/apple-app-site-association`

`public/.well-known/apple-app-site-association` lets the iOS apps it lists under `webcredentials` (`<team ID>.<bundle ID>`) use passkeys for `auth.zk.money`: the keyboard prototype, `YL5MS3Z639.keyboard-app.proto.zk.money`, the mobile app prototype, `YL5MS3Z639.money.zk.mobile-proto`, and the mobile app's store build, `YL5MS3Z639.money.zk.mobile`. iOS fetches it through Apple's CDN, which needs HTTP 200 and `Content-Type: application/json` without redirects; `vercel.json` pins the header because the file has no extension. The CDN caches it for up to a day. Staging's list is served by the staging apex (`iac/apex`).

## Hosting

Its own Vercel project (kept separate from `@obsidion/paylink-web` so the RP host and its
related-origins file are not co-served on paylink domains). DNS CNAME lives in `iac/accounts/prod/dns.tf`.

## Develop

```sh
pnpm dev      # serve locally
pnpm build    # emit dist/ (public/ copied to dist root)
```
