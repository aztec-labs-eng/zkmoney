# @obsidion/zk-money-web

The static `{name}.zk.money` page: resolves a tag to a fresh L1 stealth deposit
address (via the ens-gateway) and renders it as an EIP-681 QR any Ethereum
wallet can pay. Receive-only — no L2 address, XMTP handle, or app-connection
surface. Standalone Vite + React SPA (zero `@obsidion/*` deps, no `api/` dir).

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
