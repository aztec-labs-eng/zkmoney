# @obsidion/launch-campaign-web

Launch Campaign web app (React + Vite). Currently a blank scaffold; the actual Launch Campaign
implementation lands in a later PR.

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm typecheck  # tsc --noEmit
```

## Deploy

`.github/workflows/deploy-launch-campaign.yml` deploys prebuilt to Vercel: `vercel build` runs in CI
and `vercel deploy --prebuilt` uploads the result, so Vercel's build container never runs. The
Vercel project has no connected Git repository, making this workflow the only deploy path: anyone
who can push or PR to this repo (including bots) triggers deploys without being a Vercel team
member. A push to `next` hits the project's production slot; PRs touching this package get a preview
from ready-for-review (drafts and fork PRs deploy nothing). The `vercel-deploy` label opts a draft
PR into previews, and removing + re-adding it re-triggers a deploy on any PR (the path filter still
applies). Build/output settings are pinned in `vercel.json`.

One-time setup:

- Vercel dashboard: Root Directory empty (the CLI runs with `--cwd packages/launch-campaign-web`),
  no connected Git repository (deploys come only from the workflow).
- GitHub secrets: `VERCEL_LAUNCH_CAMPAIGN_PROJECT_ID`, plus the shared `VERCEL_TOKEN` /
  `VERCEL_ORG_ID`. Optional: a `VERCEL_TOKEN_<GITHUB_USERNAME>` secret (username uppercased,
  non-alphanumerics as `_`, e.g. `VERCEL_TOKEN_MICHAELELLIOT`) holding that teammate's own Vercel
  token gets their deploys attributed to them on Vercel; actors without one fall back to the shared
  token.

## Basic auth

Optional site-wide HTTP basic auth (`middleware.ts` on Vercel, the `devAuth` Vite plugin locally).
Off by default; enable by setting the `BASIC_AUTH_USER` and `BASIC_AUTH_PASS` envs (on Vercel, or in
`.env.local` for dev). Unset or empty `BASIC_AUTH_USER` disables the gate. The Vercel middleware
reads them from `process.env` at request time, but Vercel snapshots env vars into each deployment,
so setting or rotating them takes effect on the next deploy (no code change needed, just redeploy).
