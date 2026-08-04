# @obsidion/recovery-kit-web

Recovery Kit web app (React + Vite). Currently a blank scaffold; the actual Recovery Kit implementation lands in a later PR.

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm typecheck  # tsc --noEmit
```

Deploys to Vercel with zero config (framework auto-detected as Vite, output dir `dist/`).

## Basic auth

The whole site is gated behind HTTP basic auth (`middleware.ts` on Vercel, the `devAuth` Vite plugin locally). Credentials default to `aztec` / `4zt3c`; override with `BASIC_AUTH_USER` / `BASIC_AUTH_PASS`, or disable by setting `BASIC_AUTH_USER` to an empty string.
