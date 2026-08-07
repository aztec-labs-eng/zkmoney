# @obsidion/auth-web

Static site served at the WebAuthn Relying Party (RP) origins — `auth.zk.money` (mainnet) and
`auth.test.zk.money` (testnet/sandbox). Every iOS passkey credential is registered with the RP
matching the build's network (`PASSKEY_RP_ID_BY_NETWORK` in
`packages/mobile/wallet-mobile/src/platform/passkey/rp.ts`), so both hosts must serve the two files
Apple and browsers fetch to validate the RP. The page itself is intentionally blank.

## `.well-known` files

`public/.well-known/apple-app-site-association` (AASA) associates the iOS app
(`YL5MS3Z639.xyz.obsidion.mobile` — Apple Team ID + bundle ID) as a `webcredentials` app for the
serving domain. iOS requires it over HTTPS with `Content-Type: application/json` and no redirects;
since the file has no extension, `vercel.json` pins that header. This is what lets the app's passkey
ceremonies succeed — each RP domain in the entitlements (`webcredentials:auth.zk.money` +
`webcredentials:auth.test.zk.money`, in `packages/mobile/wallet-mobile/ios/walletmobile/*.entitlements`
+ `app.json`) must resolve to an AASA that names the same app ID. The file is domain-agnostic, so
one copy serves both hosts.

`/.well-known/webauthn` is the WebAuthn related-origins response. Unlike the AASA it is served
per host: a host-matched rewrite in `vercel.json` maps the path to the matching list under
`public/related-origins/`, so each RP grants only its own network tier. `auth.zk.money` grants
`recovery.zk.money` + `wallet.zk.money`; `auth.test.zk.money` grants `recovery.test.zk.money` +
`wallet.test.zk.money`; any other host (e.g. a Vercel preview URL) falls through to the production
list. The RP hosts themselves are not listed: a same-origin caller never triggers related-origin
validation. The split is deliberate blast-radius isolation, not a spec requirement. A compromised
test surface must not be able to run ceremonies (including PRF evaluation, which derives the MSK)
against the production RP. The WebAuthn L3 limit is five registrable origin *labels*, not five
origins; every `*.zk.money` origin shares the single label `zk`, so one list would have been
compliant. Add a subdomain to the matching per-tier list to let a future web surface create/assert
passkeys against that RP.

## Hosting

Its own Vercel project (kept separate from `@obsidion/paylink-web` so the RP hosts and their
related-origins lists are not co-served on paylink domains), with both `auth.zk.money` and
`auth.test.zk.money` attached as domains (mirrors `paylink`/`paylink.test` sharing paylink-web).
DNS CNAMEs live in `iac/envs/prod/core/dns.tf`.

> Apple's CDN caches AASA files — after the first deploy it can take up to ~24h before passkey
> ceremonies against a new RP domain succeed. The app's RP flip must not ship until this host serves
> the AASA and the CDN has picked it up.

## Develop

```sh
pnpm dev      # serve locally
pnpm build    # emit dist/ (public/ copied to dist root)
```
