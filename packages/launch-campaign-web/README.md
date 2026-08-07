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
and `vercel deploy --prebuilt` uploads the result, so Vercel's build container never runs. It fires
after "CI — Sandbox Tests" succeeds; a push to `next` hits the project's production slot, and PRs
that touch this package (or carry the `deploy-preview` label) get a preview. Build/output settings
are pinned in `vercel.json`.

One-time setup:

- Vercel dashboard: Root Directory empty (the CLI runs with `--cwd packages/launch-campaign-web`),
  Git builds disabled (deploys come only from the workflow).
- GitHub secrets: `VERCEL_LAUNCH_CAMPAIGN_PROJECT_ID`, plus the shared `VERCEL_TOKEN` /
  `VERCEL_ORG_ID`.

## Basic auth

Optional site-wide HTTP basic auth (`middleware.ts` on Vercel, the `devAuth` Vite plugin locally).
Off by default; enable by setting the `BASIC_AUTH_USER` and `BASIC_AUTH_PASS` envs (on Vercel, or in
`.env.local` for dev). Unset or empty `BASIC_AUTH_USER` disables the gate. The Vercel middleware
reads them from the project's runtime env, so setting or rotating them needs no redeploy.
