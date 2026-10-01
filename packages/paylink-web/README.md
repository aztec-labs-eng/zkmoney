# @obsidion/paylink-web

Static landing page served at `paylink.zk.money` (Ethereum + Aztec mainnet) and `paylink.test.zk.money`
(Sepolia + Aztec testnet). Paylinks are shared as `https://paylink.zk.money/claim#…` (payment links)
and `https://paylink.zk.money/request#…` (payment requests).

The page is intentionally blank: it forwards `/claim#…` and `/request#…` to the web wallet,
preserving the fragment, and sends an identifier-free landing beacon. `paylink.zk.money` forwards to
`wallet.zk.money` and reports to production metrics; every other host (the test host, previews,
localhost) forwards to `wallet.staging.zk.money` and reports to staging. The wallet shares its own
paylinks as `<wallet>/link#…`, so only payment requests and older `/claim` links pass through here.

`vercel.json` rewrites `/claim` and `/request` to `index.html` so these paths render instead of
404ing — the paylink payload rides in the URL fragment, so the server only ever sees the bare path.

## Hosting

One Vercel project serves this package with both domains attached. DNS CNAMEs live in
`iac/accounts/prod/dns.tf`. Split into per-env deployments later when this package needs
env-specific config.

> **Prod host co-habitation:** the staging IaC (`iac/zkmoney-app`, environment=staging) reserves
> `paylink.<service_domain_suffix>` for a separate paylink-storage **API** (DynamoDB + Lambda +
> CloudFront serving encrypted blobs by hash). No collision today (this landing page's test host is
> `paylink.test.zk.money`; the API is `paylink.staging.zk.money`; prod IaC doesn't exist yet). When
> prod IaC lands, `paylink.zk.money` must serve **both** — the redirect page here (`/`, `/claim`,
> `/request`) and the API's hash paths — via one host's path routing.

## Develop

```sh
pnpm dev      # serve locally
pnpm build    # emit dist/
```
