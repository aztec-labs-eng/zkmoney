# @obsidion/desktop-download-web

The public download page for the desktop wallet, served at **download.zk.money**. React + Vite,
static, styled from `@obsidion/web-ds` tokens (dark, Sen).

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm typecheck  # tsc --noEmit
```

## Where the installer links come from

The page fetches `https://dl.zk.money/desktop/latest.json` in the browser on load, so publishing a
desktop release never needs a redeploy here. Shape (`src/latest.ts`):

```json
{
  "version": "1.2.3",
  "tag": "desktop-v1.2.3",
  "publishedAt": "2026-01-01T00:00:00Z",
  "sha256sums": "https://dl.zk.money/desktop/1.2.3/SHA256SUMS",
  "platforms": {
    "mac": { "kind": "dmg", "url": "…", "sha256": "…", "size": 123 },
    "windows": { "kind": "nsis", "url": "…", "sha256": "…", "size": 123 },
    "linux": { "kind": "AppImage", "url": "…", "sha256": "…", "size": 123 }
  }
}
```

Any `platforms` key may be absent — the page renders the builds that exist. Malformed entries (no
`url`) are dropped the same way. A failed fetch, unparseable body, or an index with zero platforms
renders a "downloads are temporarily unavailable" card; there is no state that shows a broken link.

The primary button is chosen from `navigator.userAgentData?.platform ?? navigator.platform`
(`src/platform.ts`). Mobile and unrecognised platforms deliberately resolve to "unknown", which
offers every build with equal weight rather than guessing.

CORS on `dl.zk.money` is what makes the cross-origin fetch work; it is configured CDN-side, not
here. `VITE_LATEST_JSON_URL` overrides the index URL — for local work against a fixture, and on the
Vercel `staging` environment, where it points at `dl.staging.zk.money` so that deploy shows
pre-releases.

One deliberate exception: the `SHA256SUMS` link is NOT taken from the manifest. `sha256sumsUrl`
(`src/latest.ts`) builds it from the release tag against the hard-coded GitHub repo origin, so the
checksums come from separate infrastructure than the installers — a tampered CDN can't point the
link at its own checksums. The manifest's `sha256sums` field (the CDN copy) is only a fallback for
an index without a tag. This requires the repo to be public.

## Local development

`pnpm dev` serves a **mock CDN** at `/__mock/desktop/*` (the `mockDesktopCdn` plugin in
`vite.config.ts`, dev-server only — it does not exist in the production build) and the page defaults
to it, so the dev server always renders a fully populated page: fake v0.1.0 installers for all three
platforms, and download buttons that serve tiny placeholder files whose hashes match the mock
`SHA256SUMS` (served at `/__mock/desktop/0.1.0/SHA256SUMS`). The page's SHA256SUMS _link_ is the one
place dev diverges: it always points at the GitHub release (see below), which 404s until that
release exists. Note the Verify section only renders on Linux and unrecognised platforms — on a
macOS/Windows dev machine it is hidden by design (those installers are code-signed).

To see the other states in dev, override the index URL:

```shell
VITE_LATEST_JSON_URL=https://dl.zk.money/desktop/latest.json pnpm dev  # live data
VITE_LATEST_JSON_URL=/__mock/desktop/missing.json pnpm dev             # unavailable card
```

## Deploy

`.github/workflows/deploy-desktop-download-web.yml` deploys prebuilt to Vercel: `vercel build` runs
in CI and `vercel deploy --prebuilt` uploads the result, so Vercel's build container never runs. The
Vercel project has no connected Git repository, making this workflow the only deploy path: anyone
who can push or PR to this repo (including bots) triggers deploys without being a Vercel team
member. A push to `main` hits the project's production slot; a push to `next` deploys to the
`staging` custom environment; PRs touching this package get a preview from ready-for-review (drafts
and fork PRs deploy nothing). The `vercel-deploy` label opts a draft PR into previews, and removing
and re-adding it re-triggers a deploy on any PR (the path filter still applies). Build/output
settings are pinned in `vercel.json`. Until the one-time setup below is done, a preflight job skips
PR previews with a notice (instead of failing every page PR on the missing project id) — branch
deploys still fail loudly.

One-time setup:

- Vercel dashboard: create the `desktop-download-web` project with Root Directory empty (the CLI
  runs with `--cwd packages/desktop-download-web`) and no connected Git repository (deploys come
  only from the workflow).
- Vercel dashboard: attach the `download.zk.money` domain to the production slot.
- Vercel dashboard: a custom environment named `staging` (Project Settings > Environments). The
  `next` deploy runs `vercel pull --environment=staging` and fails if it doesn't exist. Set
  `VITE_LATEST_JSON_URL=https://dl.staging.zk.money/desktop/latest.json` on that environment so the
  staging page shows pre-releases (which publish to the staging CDN) rather than prod's latest.
- GitHub secrets: `VERCEL_DESKTOP_DOWNLOAD_WEB_PROJECT_ID`, plus the shared `VERCEL_TOKEN` /
  `VERCEL_ORG_ID`. Optional: a `VERCEL_TOKEN_<GITHUB_USERNAME>` secret (username uppercased,
  non-alphanumerics as `_`) holding that teammate's own Vercel token gets their deploys attributed
  to them on Vercel; actors without one fall back to the shared token.

## Bundled docs (/guide, /how-it-works)

The page also serves the desktop user docs: `src/docs.ts` imports
`packages/web-wallet-desktop/USER-GUIDE.md` and `HOW-IT-WORKS.md` verbatim at build time (`?raw`)
and renders them with `marked` on `/guide` and `/how-it-works` — those files stay canonical in the
desktop package; there is no copy to keep in sync. Cross-links between the two `.md` files are
rewritten to the page routes. `vercel.json` rewrites both paths to `index.html`, and the deploy
workflow's path filter includes both files so editing a doc redeploys the page.
