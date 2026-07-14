# @obsidion/web-faucet

A tiny public website that mints a fixed **1000 USDC** to a pasted L1 address on
Sepolia, fronting the minter EOA so TestFlight testers never hold the key.

- **Frontend** (`src/`) — single-page Vite + React form: paste an address, click
  Mint, see the Etherscan link.
- **Serverless** (`api/mint.ts`) — Vercel Node function. Resolves the live L1
  USDC address straight from oxide's hosted env-registry manifest
  (`dev.json`, pinned stream `v4` — the source of truth, so the faucet
  auto-tracks oxide token rotations with no redeploy), then signs and submits
  `mint(address, 1000e6)` from the minter EOA.

The minter private key lives **only** as a Vercel env var (`MINTER_PRIVATE_KEY`),
never in this repo.

## Develop

```sh
pnpm install                 # from the repo root
pnpm --filter @obsidion/web-faucet dev      # Vite SPA on :5173
```

To exercise the serverless function locally, run `vercel dev` (serves `/api/*`
on :3000) in a second shell — the Vite dev proxy routes `/api/*` from :5173 to
:3000. Put `MINTER_PRIVATE_KEY` in `.env.local` (gitignored).

```sh
pnpm --filter @obsidion/web-faucet build    # production SPA bundle → dist/
pnpm --filter @obsidion/web-faucet test     # vitest (registry resolver, mocked fetch)
pnpm --filter @obsidion/web-faucet typecheck
```

## Deploy

Vercel project with **Root Directory = `packages/web-faucet`**. Vercel runs
`pnpm install` at the repo root (it sees `pnpm-workspace.yaml`), then `vite
build` in this subdir. See the **Deploy & Verification Runbook** in
`docs/plans/2026-06-02-001-feat-sepolia-usdc-faucet-website-plan.md` for the full
one-time setup.

### Auto-deploy on every change

Once the repo is linked to the Vercel project (Vercel's Git integration), every
push deploys with no manual step:

- **Preview** deploy per branch / PR — Vercel comments the preview URL on the PR.
- **Production** deploy when the change merges to `main`.

Because this is a monorepo, set an **Ignored Build Step** in the Vercel project
(Settings → Git) so unrelated pushes don't trigger a faucet rebuild — Vercel
deploys only when something under this subdir changed:

```sh
git diff --quiet HEAD^ HEAD -- packages/web-faucet
```

(Exit 0 = no faucet changes = skip build.) One-time prerequisites before the
first deploy goes green: create the project, set `MINTER_PRIVATE_KEY` (Production
only) and optionally `SEPOLIA_RPC_URL`. After that it's hands-off per change.

## Environment

| Var                  | Required | Notes                                                             |
| -------------------- | -------- | ----------------------------------------------------------------- |
| `MINTER_PRIVATE_KEY` | yes      | Minter EOA key. **Production environment only.** Never committed. |
| `SEPOLIA_RPC_URL`    | no       | Overrides the public default in `api/mint.ts`. Set to the repo's Alchemy URL (locally via `.env.local`, in prod via Vercel). |

### Secret rotation

The minter key is a Vercel env var. To rotate: generate a new EOA, fund it with
Sepolia ETH, ensure it is an authorized minter on `OxideTestERC20`, set the new
`MINTER_PRIVATE_KEY` in Vercel, and redeploy. Past-key tx history stays public;
the new key is unaffected.
