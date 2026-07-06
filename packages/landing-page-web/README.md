# @obsidion/landing-page-web

Static landing page served at `paylink.zk.money` (Ethereum + Aztec mainnet) and `paylink.test.zk.money`
(Sepolia + Aztec testnet). Paylinks are shared as `https://paylink.zk.money/claim#…` (payment links)
and `https://paylink.zk.money/request#…` (payment requests); iOS intercepts these as universal links
and opens the app when installed, falling back to this page otherwise.

For now the page is intentionally blank — its only real job is serving the
`apple-app-site-association` (AASA) file at `/.well-known/apple-app-site-association`. The paylink
claim UI will land later in a separate `paylink-web` package.

## AASA

`public/.well-known/apple-app-site-association` associates the domains with the iOS app
(`YL5MS3Z639.xyz.obsidion.mobile` — Apple Team ID + bundle ID) for the `/claim*` and `/request*`
paths. Apple requires it served over HTTPS with `Content-Type: application/json` and no redirects;
since the file has no extension, `vercel.json` pins that header. `vercel.json` also rewrites `/claim`
and `/request` to `index.html` so the browser fallback (app not installed) renders instead of 404ing
— the paylink payload rides in the URL fragment, so the server only ever sees the bare path.

The app side declares these domains in the Associated Domains entitlement
(`applinks:paylink.zk.money`, `applinks:paylink.test.zk.money`) — see
`packages/mobile/wallet-mobile/ios/walletmobile/*.entitlements`.

## Hosting

One Vercel project serves this package with both domains attached (the same AASA works for both —
same appID). DNS CNAMEs live in `iac/dns/records.tf`. Split into per-env deployments later when
`paylink-web` needs env-specific config.

> **Prod host co-habitation:** the staging IaC (`iac/envs/staging/main.tf`) reserves
> `paylink.<service_domain_suffix>` for a separate paylink-storage **API** (DynamoDB + Lambda +
> CloudFront serving encrypted blobs by hash). No collision today (this landing page's test host is
> `paylink.test.zk.money`; the API is `paylink.staging.zk.money`; prod IaC doesn't exist yet). When
> prod IaC lands, `paylink.zk.money` must serve **both** — static AASA + fallback here (`/`,
> `/.well-known`, `/claim`, `/request`) and the API's hash paths — via one host's path routing.

> Apple's CDN caches AASA files — after the first deploy it can take up to ~24h before links start
> opening the app (devices re-fetch on app install/update).

## Develop

```sh
pnpm dev      # serve locally
pnpm build    # emit dist/ (public/ copied to dist root)
```
