# @obsidion/launch-campaign-web

Launch Campaign web app (React + Vite). Currently a blank scaffold; the actual Launch Campaign
implementation lands in a later PR.

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm typecheck  # tsc --noEmit
```

Deploys to Vercel with zero config (framework auto-detected as Vite, output dir `dist/`).

## Basic auth

Optional site-wide HTTP basic auth (`middleware.ts` on Vercel, the `devAuth` Vite plugin locally).
Off by default; enable by setting the `BASIC_AUTH_USER` and `BASIC_AUTH_PASS` envs (on Vercel, or in
`.env.local` for dev). Unset or empty `BASIC_AUTH_USER` disables the gate.
