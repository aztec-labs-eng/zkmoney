# @obsidion/zk-money-web

The static `{name}.zk.money` page: resolves a tag to a fresh L1 stealth deposit
address (via the ens-gateway) and renders it as an EIP-681 QR any Ethereum
wallet can pay. Also reads `/connect#<handle>.<key>` handshake links: the page
fetches the encrypted connect packet from paylinkStorage by `handle`, decrypts
it in the browser with the fragment `key` (which never leaves the URL bar), and
— for a name-less link — renders the packet's embedded stealth address.
Receive-only — no L2 address, XMTP handle, or app-connection surface.
Standalone Vite + React SPA (zero `@obsidion/*` deps, no `api/` dir).

## Connect-packet behavior (`/connect#<handle>.<key>`)

| link | packet | result |
|------|--------|--------|
| `{name}.zk.money/connect#…` | (not decrypted) | gateway — a fresh per-visit address for `{name}` beats the packet's reusable one for unlinkability |
| `zk.money/connect#…` (name-less) | embedded `stealthAddress`, supported version | embedded address, rendered with an **"address provided by this link"** hint (it came from the packet, not the registry) |
| `zk.money/connect#…` | valid packet, nothing payable on the web | "open in the app" state |
| `zk.money/connect#…` | 404 (redeemed/expired) | "link already used or expired" (single-use lifecycle, non-retriable) |
| `zk.money/connect#…` | tampered / undecryptable / malformed | fail-closed error |
| `…/request#…` | — | **dormant**: a graceful "opens in the Obsidion app" state until the sharer side mints `/request` links (the amount + named-embedded surfaces ship with that workstream) |

The decrypt is a lockstep port of the SDK's `HandshakeConnectService` scheme
(AES-256-GCM, HKDF-SHA256), pinned by an SDK-produced golden vector — see
`src/lib/connectCrypto.ts`. A supported packet version must match BOTH the
format (`1.0`) and this page's `VITE_NETWORK` (a cross-chain packet degrades
rather than soliciting payment on the wrong chain). After a successful decrypt
the fragment (the decryption key) is stripped from the URL/history.

## Config (`.env`, build-time)

Copy `.env.example`. All vars are required:

| Var | Meaning |
|-----|---------|
| `VITE_GATEWAY_URL` | ens-gateway base URL (e.g. `http://localhost:5030`, `https://ens.dev.zk.money`) |
| `VITE_PAYLINK_STORAGE_URL` | paylinkStorage base URL (e.g. `http://localhost:5020`) — the connect-blob store behind `/connect#…` links |
| `VITE_BASE_DOMAIN` | base domain; `{name}` is the label before it (`dev.zk.money`; `localhost` for local) |
| `VITE_NETWORK` | `sandbox` (any chainId) / `testnet` (11155111) / `mainnet` (1) — asserted vs `VITE_L1_CHAIN_ID` at startup |
| `VITE_L1_CHAIN_ID` | L1 chain id encoded in the EIP-681 URI; must equal the gateway's L1 chain |
| `VITE_TOKEN_ADDRESS` | bridged ERC-20 the QR tells senders to pay (from the gateway's boot log `Token: 0x…`) |

> FUTURE: resolve the address (and token) via viem ENS CCIP-Read against the
> OffchainResolver instead of trusting the gateway's HTTP response — see
> `src/lib/gatewayClient.ts`.

## Develop / test / build

```sh
pnpm dev        # vite dev server (:5173)
pnpm test       # vitest
pnpm typecheck  # tsc --noEmit
pnpm build      # vite build -> dist/
```

**Local testing:** the page reads the name from the *subdomain*, so use a
`*.localhost` host (Chrome/Firefox route these to 127.0.0.1 automatically) with
`VITE_BASE_DOMAIN=localhost`:

```
http://<tag>.localhost:5173
```

`<tag>` must be registered on the gateway with L1 stealth keys (spending +
viewing + refund), else you get the "not receiving" state.

Connect links work the same way — share a link from the app, then open

```
http://<tag>.localhost:5173/connect#<handle>.<key>   # named: resolves {tag} via the gateway
http://localhost:5173/connect#<handle>.<key>         # name-less: decrypts the packet
```

with `VITE_PAYLINK_STORAGE_URL` pointing at a running paylinkStorage
(`http://localhost:5020`).

## App Store badge — add the official asset

The Download CTA renders Apple's official **"Download on the App Store"** badge
from `public/app-store-badge.svg`. That badge is Apple's trademark/marketing
asset and is **not** committed here. Download the official SVG and place it at
`public/app-store-badge.svg`, used **unmodified** per Apple's guidelines:

- App Store badges (Apple Marketing Resources):
  https://developer.apple.com/app-store/marketing/guidelines/#section-badges

Until the file is present the CTA falls back to the badge's alt text.

## Deploy

Static hosting (dev tier `*.dev.zk.money`) is the `iac/modules/spa-site`
Terraform module — see its README for wiring + the `build → S3 sync →
invalidate` deploy.

**Connect-path deploy gates** (not catchable by local tests):

1. The edge CSP in `iac/modules/spa-site` hardcodes `connect-src 'self'
   <gateway>` — it must also allow the paylinkStorage origin or the blob fetch
   is blocked in-browser (the in-page meta CSP already includes both).
2. paylinkStorage CORS: the dev Express tier is `origin: true` +
   `credentials: true` — before any deployed tier, lock it to `*.zk.money`
   (+ localhost) and drop `credentials` (this read path needs no cookies). The
   prod Lambda tier currently sets no CORS header at all.
