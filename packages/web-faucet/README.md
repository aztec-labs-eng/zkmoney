# @obsidion/web-faucet

A small internal faucet website for the zk.money team. It sends a fixed amount of a configured token to a pasted Ethereum address or ENS name, on a per-network basis:

- **Sepolia**: mints **1000 TST** to the recipient (`mint(to, amount)` on the test token). Open to anyone by default.
- **Ethereum mainnet**: transfers a fixed amount of **BOLD** (see `config.json`) from a team-funded pool EOA (`transfer(to, amount)`). Gated behind Google sign-in: a valid Google ID token (JWT) with `email_verified: true` and an email domain in the `ALLOWED_DOMAINS` whitelist.

The purpose of the mainnet faucet is to let team members grab BOLD for testing zk.money without anyone sharing the pool key.

## How it works

- **Frontend** (`src/`): single-page Vite + React app styled to match `packages/payment-page-web` (dark glass panels, Sen type, purple glow). Network selector, recipient input (address or ENS), Google sign-in state, one action button.
- **Serverless** (`api/`): Vercel Node functions.
  - `GET /api/config`: public per-network config (symbol, amount, mode, auth requirement) + allowed domains.
  - `GET /api/auth/login` → `GET /auth/google/callback` (rewritten to `api/auth/callback.ts` in `vercel.json`): Google OAuth 2.0 authorization-code flow with `state` (CSRF) and `nonce` (token binding). The callback stores the Google **ID token** in an `HttpOnly; Secure; SameSite=Lax` cookie; nothing token-shaped is ever exposed to JS.
  - `GET /api/auth/me`, `POST /api/auth/logout`: session introspection / sign-out.
  - `GET /api/resolve?name=...`: ENS preview for the recipient field (the resolved address shown under the input). Server-side so the RPC key stays out of the browser. Deliberately uncached end to end: stealth-address names (e.g. Fluidkey `*.fkey.id`) return a fresh address per lookup, so the preview address and the address actually funded at submit time will differ for such names; both belong to the recipient.
  - `POST /api/drip { network, recipient }`: the faucet. For auth-gated networks it re-verifies the cookie's Google JWT on **every request** against Google's JWKS (signature, `aud`, `iss`, `exp`), requires `email_verified: true`, and requires the email domain to be whitelisted. Then it resolves the recipient (hex address, or ENS name via viem's universal resolver on mainnet, which covers CCIP-read offchain names like `*.cb.id`), simulates the contract call, and submits it.
  - `POST /api/quota { network, recipient? }`: authenticated test endpoint that consumes exactly the cooldown a real drip would (same keys, same store) without touching a chain. See "Testing the rate limit".

### Security properties

- Transfer-mode networks (real funds) are **hard-wired to require auth** in `api/_lib/config.ts`, even if `config.json` says otherwise.
- The whitelist is exact-domain, case-insensitive; subdomains do not inherit access. An empty/unset `ALLOWED_DOMAINS` fails closed (500, no drips) for gated networks.
- Amounts are fixed server-side from `config.json`; the client only picks a network and a recipient.
- OAuth callback errors redirect with fixed error codes, never reflected text. `POST` endpoints require a JSON `Content-Type`, which blocks HTML-form CSRF; the session cookie is additionally `SameSite=Lax`.
- Mixed-case addresses are checksum-validated; a failed checksum is rejected rather than "fixed".
- Cooldowns (`config.json` `cooldownSeconds`) are keyed by the **Google account id** (the ID token `sub` claim) on gated networks and by client IP on open ones, plus the resolved recipient address. The attempt itself consumes the window at check time, so concurrent duplicates collapse to one drip and a failed send still burns the window. Note: for rotating stealth names (fkey.id) the recipient key rotates with each drip, so the account key is the binding limit. With the Upstash Redis integration connected (see Deploy) the reserve runs as one atomic Lua script shared by all serverless instances, and store outages fail closed; without it, the store is in-process memory (local dev). The hard gates for mainnet remain the whitelist and the fixed amount.
- `vercel.json` sets `X-Frame-Options: DENY` (clickjacking), `nosniff`, and a no-referrer policy.
- Optional site-wide HTTP basic auth (`middleware.ts`, Vercel Edge Middleware; mirrored by the dev server): set `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` and every request, static or API, gets a 401 challenge first. A successful login also sets a one-year `HttpOnly` cookie (`faucet_basic_auth`, a SHA-256 of the credentials) that the gate accepts in place of the header, so a browser prompts once rather than once per session; rotating the credentials revokes it. Off when `BASIC_AUTH_USER` is unset.

## Configuration

### config.json

Everything public and tweakable lives in `config.json` at the package root. Per network:

| Field             | Meaning                                                                       |
| ----------------- | ----------------------------------------------------------------------------- |
| `chainId`         | 11155111 (Sepolia) or 1 (mainnet). Others need a chain added in `api/drip.ts`. |
| `mode`            | `"mint"` calls `mint(to, amount)`; `"transfer"` calls `transfer(to, amount)`.  |
| `tokenSymbol`     | Display symbol (TST, BOLD).                                                    |
| `tokenAddress`    | ERC-20 contract address. config.json is the only place this lives.             |
| `contractAddress` | Optional. Contract the faucet calls; defaults to `tokenAddress`.               |
| `tokenDecimals`   | Decimals used to scale `amount`.                                               |
| `amount`          | Human units per drip ("1000", "5").                                           |
| `requireAuth`     | Google sign-in + whitelist gate. Forced `true` for `transfer` mode.            |
| `cooldownSeconds` | Per-email (gated) or per-IP (open) + per-recipient cooldown window.            |
| `explorerBaseUrl` | Used to build the tx link in responses.                                        |

Deliberate split, no overlap: token addresses / amounts / chain ids live **only** in config.json; RPC endpoints and keys live **only** in the environment. The retired knobs (`<ID>_TOKEN_ADDRESS` env vars, a config.json `rpcUrl`) are hard errors if set, so a stale value can't silently win.

Shipped defaults: Sepolia mints 1000 TST (`0x6b9ef1…0334`, the current oxide staging test token, 18 decimals), mainnet sends BOLD (`0x6440f1…b01d`, BOLD Stablecoin, 18 decimals). Both token contracts verified on-chain via `symbol()` / `decimals()`.

### Environment

See `.env.example` for the full list: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ALLOWED_DOMAINS` (space-delimited), `PUBLIC_BASE_URL`, per-network `<ID>_FAUCET_PRIVATE_KEY` / `<ID>_RPC_URL`, `ENS_RPC_URL` (always a mainnet node; ENS lives on mainnet no matter what the networks target), and `FAUCET_DEBUG`.

### Debugging

Set `FAUCET_DEBUG=1` to log, for every drip and ENS lookup, exactly what is being called: the function signature, contract address, decoded arguments, raw calldata, sender, chain, and the RPC endpoint used. Example:

```
[faucet:debug] contract call {
  "network": "mainnet", "networkName": "Ethereum Mainnet", "chain": "Ethereum", "chainId": 1,
  "rpcUrl": "https://eth-mainnet.g.alchemy.com/v2/…",
  "mode": "transfer",
  "signature": "transfer(address to, uint256 amount) returns (bool)",
  "contract": "0x6440f1…b01d",
  "token": { "symbol": "BOLD", "address": "0x6440f1…b01d", "decimals": 18 },
  "from": "0x…",
  "args": { "to": "0x…", "amount": "1250000000000000000 (1.25 BOLD at 18 decimals)" },
  "calldata": "0xa9059cbb…"
}
```

### Testing the rate limit

Sign in on the site, copy the `faucet_session` cookie value from devtools (Application → Cookies), then:

```sh
curl -i -X POST https://obsidion-faucet.vercel.app/api/quota \
  -H "Content-Type: application/json" \
  -H "Cookie: faucet_session=<value>" \
  -d '{"network":"mainnet"}'
```

The first call returns 200 and burns your account's window; repeats within `cooldownSeconds` return 429 with a `Retry-After` header, exactly as a real drip would (shared keys, shared store). Pass `"recipient"` too to also consume the per-recipient key. Add `-u user:pass` if basic auth is enabled.

Ops notes:

- The Sepolia key must be an **authorized minter** on the test token and hold Sepolia ETH for gas.
- The mainnet key holds the BOLD pool **and** ETH for gas. Fund it with only what the team needs; the faucet is the only thing that should ever sign with it.
- Rotation: generate a new EOA, fund/authorize it, update the env var in Vercel, redeploy.

## Develop

```sh
pnpm install                                # from the repo root
pnpm --filter @obsidion/web-faucet dev      # SPA + API on :5173, one process
```

`pnpm dev` serves the whole app: the `devApi` plugin in `vite.config.ts` mounts the real `api/` functions into the Vite dev server (mirroring Vercel's routing, including the `/auth/google/callback` rewrite) and loads `.env` (gitignored; copy from `.env.example`) into `process.env` the way Vercel injects project env vars. No `vercel dev` needed. With no `.env` at all, the UI still loads; drips fail with the specific missing-var error and sign-in redirects back with `not_configured`. For local Google sign-in, `http://localhost:5173/auth/google/callback` must be an authorized redirect URI on the OAuth client.

```sh
pnpm --filter @obsidion/web-faucet build      # production SPA bundle → dist/
pnpm --filter @obsidion/web-faucet test       # vitest (config, auth, cooldown, endpoints)
pnpm --filter @obsidion/web-faucet typecheck
```

## Deploy

Vercel project with **Root Directory = `packages/web-faucet`**, currently deployed at `obsidion-faucet.vercel.app`; `faucet.zk.money` is the canonical domain to attach to the project. Vercel runs `pnpm install` at the repo root (it sees `pnpm-workspace.yaml`), then `vite build` in this subdir; `api/*` become serverless functions.

One-time setup: create the Google OAuth client (Web application) with an `/auth/google/callback` redirect URI per domain (see `.env.example`), then set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ALLOWED_DOMAINS`, `PUBLIC_BASE_URL`, `SEPOLIA_FAUCET_PRIVATE_KEY`, and `MAINNET_FAUCET_PRIVATE_KEY` (Production only) in the Vercel project.

Set `PUBLIC_BASE_URL` to the canonical URL. Vercel serves the app on unbounded per-deployment and branch hostnames; a sign-in started from one of those would derive an unregistered redirect URI and Google rejects it with `redirect_uri_mismatch`. With `PUBLIC_BASE_URL` set, `/api/auth/login` first bounces the browser to the canonical host, so the whole OAuth flow (state cookie, callback, session cookie) runs on one registered domain no matter where the user started.

For the shared cooldown store, connect **Upstash (Redis)** from the project's Storage tab (Marketplace, free plan is ample) and redeploy; the injected `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_*`) vars are picked up automatically. Without it the cooldown degrades to per-instance memory.

### Auto-deploy on every change

With Vercel's Git integration linked, every push deploys (preview per PR, production on merge to `main`). Because this is a monorepo, set an **Ignored Build Step** (Settings → Git) so unrelated pushes don't trigger a faucet rebuild:

```sh
git diff --quiet HEAD^ HEAD -- packages/web-faucet
```

(Exit 0 = no faucet changes = skip build.)

## AWS production artifact

Build the dependency closure from the repository root with `pnpm --filter '@obsidion/web-faucet...' -r run build`, then run `pnpm --filter @obsidion/web-faucet zip`. The ZIP task requires the system `zip` command and writes `packages/web-faucet/faucet.zip`, exporting `index.handler` for Node.js 24 and HTTP API payload version 2.0.

The AWS entry loads only `/obsidion/prod/web-faucet/` through service-runtime. Set `PUBLIC_BASE_URL` to the mapped HTTPS origin. Drips require `FAUCET_DRIPS_ENABLED=true`; `FAUCET_COOLDOWN_TABLE` selects the production DynamoDB table: actor and recipient reservations are atomic, `expiresAt` is checked in milliseconds, and the seconds `ttl` is cleanup only. Vercel and local development retain Redis/memory cooldowns.
