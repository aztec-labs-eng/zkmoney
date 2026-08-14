# @obsidion/desktop-download-web

The public download page for the desktop wallet, served at **download.zk.money**. React + Vite,
static, styled from `@obsidion/web-ds` tokens (dark, Sen).

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm typecheck  # tsc --noEmit
```

## Where the installer links come from

The page's links are **fully static** — installers are GitHub release assets, and the buttons embed
GitHub's stable permalinks (`src/releases.ts`):

```
https://github.com/aztec-labs-eng/obsidion-wallet/releases/latest/download/<asset-name>
```

`releases/latest` always resolves to the newest FULL release — GitHub excludes pre-releases (the
staging channel) and drafts — so publishing a release updates every link with no redeploy here. This
works because the artifact names carry no version (`zkmoney-desktop-mac-arm64.dmg`,
`zkmoney-desktop-windows-setup.exe`, `zkmoney-desktop-linux-x64.AppImage` — see the desktop
package.json's `build.*.artifactName`). Renaming an artifact is a breaking change to this page:
update `src/releases.ts` in the same PR. One display-only fetch decorates the buttons: the latest
version number from GitHub's `releases/latest` API (`useLatestVersion`), which resolves exactly like
the permalinks. It is garnish, not plumbing — offline, rate-limited (60/hr per visitor IP,
unauthenticated) or blocked, the label falls back to "latest release" and every link still works.
File sizes aren't shown; the "all versions" link hands off to GitHub's releases page for that.

The primary button is chosen from `navigator.userAgentData?.platform ?? navigator.platform`
(`src/platform.ts`). Mobile and unrecognised platforms deliberately resolve to "unknown", which
offers every build with equal weight rather than guessing.

## Local development

`pnpm dev` renders the real page — there is nothing to mock. The download and SHA256SUMS links point
at the GitHub release permalinks (and the version label reads the real GitHub API), which 404 / stay
blank until the first public full release exists. Note the Verify section only renders on Linux and
unrecognised platforms — on a macOS/Windows dev machine it is hidden by design (those installers are
code-signed).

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
  `next` deploy runs `vercel pull --environment=staging` and fails if it doesn't exist.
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
