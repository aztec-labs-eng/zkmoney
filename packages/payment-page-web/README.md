# Obsidion Payment Page (web)

Next.js app serving the public payment page for a paylink recipient — the page someone with no
Obsidion account lands on to pay a user. Look and feel modelled on `revolut.me/<username>`
(profile header, amount hero, note, stacked pay buttons).

`/<username>` renders the page; profile data is hardcoded in `lib/profile.ts` until it's wired
to the paylink backend.

## Develop

```sh
pnpm --filter @obsidion/payment-page-web dev    # http://localhost:3000/zkmike
pnpm --filter @obsidion/payment-page-web build  # production build (also typechecks)
```

## Deploy

Vercel project with **Root Directory = `packages/payment-page-web`** (framework preset:
Next.js). Vercel runs `pnpm install` at the repo root (it sees `pnpm-workspace.yaml`), then
builds this subdir.

Deploys run from GitHub Actions (`.github/workflows/deploy-payment-page.yml`) — preview on PRs
touching this package, production on merge to `main`. **Disable the Vercel Git integration for
this project** (Settings → Git) so deploys aren't duplicated.

One-time setup — link the project and add repo secrets:

```sh
cd packages/payment-page-web && npx vercel link   # creates .vercel/project.json (gitignored)
```

| Secret                            | Value                                      |
| --------------------------------- | ------------------------------------------ |
| `VERCEL_TOKEN`                    | Vercel account token (account → Settings)  |
| `VERCEL_ORG_ID`                   | `orgId` from `.vercel/project.json`        |
| `VERCEL_PROJECT_ID_PAYMENT_PAGE`  | `projectId` from `.vercel/project.json`    |
