# @obsidion/auth-web

Static site served at `auth.zk.money` — the WebAuthn Relying Party (RP) origin. Every iOS passkey
credential is registered with `rpId = auth.zk.money` (`PASSKEY_RP_ID` in
`packages/mobile/wallet-mobile/src/platform/passkey/rp.ts`), so this host must serve the two files
Apple and browsers fetch to validate the RP. The page itself is intentionally blank.

## `.well-known` files

`public/.well-known/apple-app-site-association` (AASA) associates the iOS app
(`YL5MS3Z639.xyz.obsidion.mobile` — Apple Team ID + bundle ID) as a `webcredentials` app for this
domain. iOS requires it over HTTPS with `Content-Type: application/json` and no redirects; since the
file has no extension, `vercel.json` pins that header. This is what lets the app's passkey ceremonies
(`rpId = auth.zk.money`) succeed — the domain in the entitlement
(`webcredentials:auth.zk.money`, in `packages/mobile/wallet-mobile/ios/walletmobile/*.entitlements` +
`app.json`) must resolve to an AASA that names the same app ID.

`public/.well-known/webauthn` authorizes exactly four production origins to use `auth.zk.money`: `https://auth.zk.money`, `https://recovery.zk.money`, `https://wallet.zk.money` and `https://launch.zk.money`. The wallet and campaign use related-origin WebAuthn requests. Staging and previews use `staging.zk.money` through the domain-suffix rule and are excluded from this document.

Publish this document before deploying the production wallet, campaign and desktop RP changes. Verify HTTP 200 and `Content-Type: application/json` over public HTTPS, without redirects or authentication. See the [browser RP runbook](../../docs/account/web-passkey-rps.md) for the coordinated rollout and physical-device checks.

## Hosting

Its own Vercel project (kept separate from `@obsidion/paylink-web` so the RP host and its
related-origins file are not co-served on paylink domains). DNS CNAME lives in `iac/accounts/prod/dns.tf`.

> Apple's CDN caches AASA files — after the first deploy it can take up to ~24h before passkey
> ceremonies against a new RP domain succeed. The app's RP flip must not ship until this host serves
> the AASA and the CDN has picked it up.

## Develop

```sh
pnpm dev      # serve locally
pnpm build    # emit dist/ (public/ copied to dist root)
```
