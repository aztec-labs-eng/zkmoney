# @obsidion/landing-page-web

Static landing page served at `claim.zk.money` (Ethereum + Aztec mainnet) and `claim.test.zk.money`
(Sepolia + Aztec testnet). Paylinks are shared as `https://claim.zk.money/…`; iOS intercepts these
as universal links and opens the app when installed, falling back to this page otherwise.

For now the page is intentionally blank — its only real job is serving the
`apple-app-site-association` (AASA) file at `/.well-known/apple-app-site-association`. The paylink
claim UI will land later in a separate `paylink-web` package.

## AASA

`public/.well-known/apple-app-site-association` associates the domains with the iOS app
(`YL5MS3Z639.xyz.obsidion.mobile` — Apple Team ID + bundle ID). Apple requires it served over HTTPS
with `Content-Type: application/json` and no redirects; since the file has no extension, `vercel.json`
pins that header.

The app side declares these domains in the Associated Domains entitlement
(`applinks:claim.zk.money`, `applinks:claim.test.zk.money`) — see
`packages/mobile/wallet-mobile/ios/walletmobile/*.entitlements`.

## Hosting

One Vercel project serves this package with both domains attached (the same AASA works for both —
same appID). DNS CNAMEs live in `iac/dns/records.tf`. Split into per-env deployments later when
`paylink-web` needs env-specific config.

> Apple's CDN caches AASA files — after the first deploy it can take up to ~24h before links start
> opening the app (devices re-fetch on app install/update).

## Develop

```sh
pnpm dev      # serve locally
pnpm build    # emit dist/ (public/ copied to dist root)
```
