# @obsidion/desktop-download-web

The download page for the desktop wallet, served at **download.zk.money** behind HTTP basic auth
(below). React + Vite, static, styled from `@obsidion/web-ds` tokens (dark, Sen).

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm test       # vitest run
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
`zkmoney-desktop-mac-x64.dmg`, `zkmoney-desktop-windows-setup.exe`,
`zkmoney-desktop-linux-x64.AppImage` — see the desktop package.json's `build.*.artifactName`, and
the explicit `--arm64`/`--x64` flags in the release workflow's matrix that pin the `${arch}` half).
Renaming an artifact is a breaking change to this page: update `src/releases.ts` in the same PR.
macOS ships two installers and the browser cannot tell Apple Silicon from Intel (Safari reports
"MacIntel" on both), so the page leads with Apple Silicon and links the Intel build beside it. One
display-only fetch decorates the buttons: the latest version number from GitHub's `releases/latest`
API (`useLatestVersion`), which resolves exactly like the permalinks. It is garnish, not plumbing —
offline, rate-limited (60/hr per visitor IP, unauthenticated) or blocked, the label falls back to
"latest release" and every link still works. File sizes aren't shown; the "all versions" link hands
off to GitHub's releases page for that.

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
settings are pinned in `vercel.json`. Until the one-time setup below is done, the gate job's
provisioning preflight skips PR previews with a notice (instead of failing every page PR on the
missing project id) — branch deploys still fail loudly.

Previews take two workflows, and the split is a security boundary rather than a convenience.
`.github/workflows/ci-vercel-pages.yml` builds the bundle from PR code holding no secrets and
uploads it as an artifact; the deploy workflow picks that artifact up over `workflow_run`, which
always runs the default branch's copy of the file. A `pull_request`-triggered deploy would instead
run the PR's own copy of the workflow with the Vercel token in scope, and a `pnpm install` lifecycle
script could hijack any later step even without editing the file. So the deploy job checks out the
PR's **base** commit, never its head, and rewrites `vercel.json`'s `buildCommand` — executable code
in its own right — to a no-op before `vercel build`, which then runs only to turn the trusted
rewrites and headers into the deployment's route config. A build run whose head no longer matches
the PR's is skipped rather than deployed, so the artifact, the stable alias, and the GitHub
Deployment record always name the same commit. Branch and dispatch deploys have no build run and
build in-job from already-merged code.

One-time setup:

- Vercel dashboard: create the `desktop-download-web` project with Root Directory empty (the CLI
  runs with `--cwd packages/desktop-download-web`) and no connected Git repository (deploys come
  only from the workflow).
- Vercel dashboard: attach the `download.zk.money` domain to the production slot, then copy the
  CNAME target it shows (shape `<hash>.vercel-dns-0NN.com.`) into the commented-out `download` entry
  in `iac/accounts/prod/dns.tf` and apply. The record is deliberately absent until then: a
  placeholder target applies cleanly and would leave the official download domain resolving to a
  host that does not exist.
- Vercel dashboard: a custom environment named `staging` (Project Settings > Environments). The
  `next` deploy runs `vercel pull --environment=staging` and fails if it doesn't exist.
- GitHub secrets: `VERCEL_DESKTOP_DOWNLOAD_WEB_PROJECT_ID`, plus the shared `VERCEL_TOKEN` /
  `VERCEL_ORG_ID`. Every deploy is attributed to the shared token; selecting a per-actor
  `VERCEL_TOKEN_<ACTOR>` required handing `toJSON(secrets)` — the whole repository secret store — to
  the deploy job, which is not a trade worth a display name on the Vercel dashboard. The GitHub
  Deployment record and the run link already identify who deployed.

## Routing and the sidebar

`src/docs.ts` holds the whole route table. `resolveRoute` maps a pathname to one of three outcomes:
the download page at `/`, a bundled doc at its own path, or not-found. `vercel.json` hands every
path the filesystem does not answer — except `/assets/`, which keeps its own 404 so a missing hashed
file cannot be cached as HTML for a year — to `index.html`, so the CDN decides nothing about routes
and the table cannot drift out of step with the deployment. The one rule Vercel applies before the
rewrite is the basic auth gate, which covers every path (below).

The sidebar comes from the same table. Every entry carries a required `nav` field with its group and
its label, and `docNav()` derives the sidebar from those fields. A page therefore cannot exist
unlisted, and the sidebar cannot list a page that does not resolve. Adding a page is one entry in
`DOC_PAGES`. `test/routes.test.ts` pins the route list and the sidebar shape literally, so adding or
removing a page is a deliberate edit rather than a silent one.

The cost of that arrangement is a soft 404: an unknown path answers HTTP 200 with the not-found
body, which sets `robots: noindex` on itself. A real 404 status would need either a per-route
rewrite list in `vercel.json` — the second list this design exists to remove — or a serverless
function. Neither is worth it at seven pages.

## Docs content

Product documentation lives in `content/` as plain markdown and is bundled at build time (`?raw`).
`marked` runs with no sanitizer because every source document is committed to this repository.
Anything bundled here must stay repository-committed for that to hold.

`.github/scripts/detect-domains.mjs` names these paths in `BUNDLED_DOC_PATHS` so a content-only
change still runs this package's checks; every other markdown path is stripped before CI computes
its flags.

## Basic auth

`middleware.ts` is a Vercel Routing Middleware (Node.js runtime). It carries no `matcher`, so it
runs on every request before the CDN answers: the download page at `/`, every doc page, the hashed
files under `/assets/`, and `favicon.svg`. It answers `401` with a `WWW-Authenticate: Basic`
challenge unless the request carries the pair set in the Vercel environment variables
`BASIC_AUTH_USER` and `BASIC_AUTH_PASS`. The gate fails closed: if either variable is unset or
empty, the whole site answers `401` to everyone. Set both variables on the production, `staging`,
and preview environments of the Vercel project. The username must not contain a colon; the password
may. `pnpm dev` runs without the middleware, so nothing gates locally.

Gating `/assets/` is what makes the gate mean something. `src/docs.ts` imports every document with
`?raw`, so the whole documentation text sits in the one JavaScript chunk the site loads. While `/`
was open, that chunk was readable by anyone and the gate on a doc path hid a URL rather than its
content.

Limits:

- The installers themselves are GitHub release assets and this gate does not cover them. Anyone who
  can reach the repository's releases page can still download a build. Repository visibility, not
  this middleware, is what withholds the binaries.
- Basic auth sends the username and password on every request. TLS is its only protection in
  transit. Treat it as an obscurity gate, not as an access-control boundary. Never put anything
  genuinely sensitive behind it.
- Every request now invokes a function instead of being answered from the CDN alone.
- The deploy workflow builds pull-request previews from the base commit, so the pull request that
  adds or edits `middleware.ts` does not carry that change in its own preview. Validate it with a
  `workflow_dispatch` run on the branch (`production=false`), or on the `staging` environment after
  the merge to `next`. Preview and staging URLs sit behind Vercel deployment protection, so `curl`
  needs a Protection Bypass for Automation secret or a relaxed setting.

## Bundled desktop docs (/guide, /how-it-works)

`src/docs.ts` also imports `packages/web-wallet-desktop/USER-GUIDE.md` and `HOW-IT-WORKS.md`
verbatim — those files stay canonical in the desktop package; there is no copy to keep in sync.
Cross-links between the two `.md` files are rewritten to the page routes. The deploy workflow's path
filter includes both files, so editing a doc redeploys the page.

## Measuring readership

There is no analytics code on these pages, and adding some is a deliberate no.

The number the launch experiment needs is a daily count of visits to `/docs/*` — whether anybody
reads the documentation at all. Vercel's own request analytics answers that for the deployed project
with no code, no beacon and no cookie, which matters on pages whose subject is what the product can
see about you.

If that proves too coarse, the smallest next step is Vercel Web Analytics, which is one line in
`index.html` (`<script defer src="/_vercel/insights/script.js"></script>`) plus a toggle on the
project. It needs no dependency and no lockfile change. Take that step only when the dashboard
number has actually failed to answer the question.

What is NOT available at any price here is the _fraction_ of new accounts that read the docs. That
needs an identifier that spans two origins and survives a tab close, which the wallet's analytics
consent wording rules out.
