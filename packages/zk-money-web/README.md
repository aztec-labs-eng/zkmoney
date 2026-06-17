# @obsidion/zk-money-web

The static `{name}.zk.money` page: resolves a tag to a fresh L1 stealth deposit
address (via the ens-gateway) and renders it as an EIP-681 QR any Ethereum
wallet can pay. Also reads serverless `/connect#<base64url-cbor>` handshake
links: the WHOLE handshake packet rides inline in the link fragment as plaintext
base64url-CBOR, so the page decodes it offline (no server, no decryption) and —
for a name-less link — renders the packet's embedded stealth address.
Receive-only — no L2 address, XMTP handle, or app-connection surface.
Standalone Vite + React SPA (zero `@obsidion/*` deps, no `api/` dir).

## Connect-packet behavior (`/connect#<base64url-cbor>`)

| link | packet | result |
|------|--------|--------|
| `{name}.zk.money/connect#…` | (not decoded) | gateway — a fresh per-visit address for `{name}` beats the packet's embedded one for unlinkability |
| `zk.money/connect#…` (name-less) | embedded `stealthAddress`, supported version | embedded address, rendered with an **"address provided by this link"** hint (it came from the packet, not the registry) |
| `zk.money/connect#…` | valid packet, nothing payable on the web | "open in the app" state |
| `zk.money/connect#…` | malformed / forged / oversized | fail-closed error (retriable) |
| `…/request#…` | — | **dormant**: a graceful "opens in the Obsidion app" state until the sharer side mints `/request` links |

The inline codec (`src/lib/handshakeInlineCodec.ts`) is a **decode-only mirror**
of the canonical `@obsidion/front-core` codec — duplicated, not imported,
because this SPA is intentionally `@obsidion`/`@aztec`-dependency-free. It is the
THIRD copy (front-core ↔ `xmtp-bot` ↔ here); all three are pinned to one shared
golden-vector fixture, so **change one, change all three**. A supported packet
version must match BOTH the format (`1.0`) and this page's `VITE_NETWORK` (a
cross-chain packet degrades rather than soliciting payment on the wrong chain).
The fragment is a public plaintext packet, so stripping it from the URL after
parse is cosmetic, not a confidentiality measure.

## Config (`.env`, build-time)

Copy `.env.example`. All vars are required:

| Var | Meaning |
|-----|---------|
| `VITE_GATEWAY_URL` | ens-gateway base URL (e.g. `http://localhost:5030`, `https://ens.dev.zk.money`) |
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
http://<tag>.localhost:5173/connect#<base64url-cbor>   # named: resolves {tag} via the gateway
http://localhost:5173/connect#<base64url-cbor>         # name-less: decodes the inline packet
```

No backend is involved in the connect path — the packet is decoded entirely in
the browser.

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

**Connect-path deploy gate** (not catchable by local tests):

- The edge CSP in `iac/modules/spa-site` hardcodes `connect-src 'self'
  <gateway>` — that single gateway origin is all the connect path needs now.
  Serverless v2 removed the paylinkStorage fetch entirely, so no paylinkStorage
  origin (or its CORS) is required anymore.
