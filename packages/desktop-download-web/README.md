# @obsidion/desktop-download-web

The download page for the desktop wallet, served at **download.zk.money**, and the product docs,
served by the same deploy at **docs.zk.money** (on staging, `download.staging.zk.money` and
`docs.staging.zk.money`). React + Vite, static, styled from `@obsidion/web-ds` tokens (dark, Sen).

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
- Vercel dashboard: attach `download.zk.money` and `docs.zk.money` to the production slot, and
  `download.staging.zk.money` and `docs.staging.zk.money` to the `staging` environment. DNS alone
  serves nothing: Vercel issues the certificate only once the domain is attached on its side too.
  The CNAMEs live in `iac/accounts/prod/dns.tf` and `iac/accounts/staging/dns.tf` (`cname_records`,
  the project-specific target from the Domains tab), applied from a workstation; the live production
  `download` record was created by hand and is not managed there.
- Vercel dashboard: a custom environment named `staging` (Project Settings > Environments). The
  `next` deploy runs `vercel pull --environment=staging` and fails if it doesn't exist.
- GitHub secrets: `VERCEL_DESKTOP_DOWNLOAD_WEB_PROJECT_ID`, plus the shared `VERCEL_TOKEN` /
  `VERCEL_ORG_ID`. Every deploy is attributed to the shared token; selecting a per-actor
  `VERCEL_TOKEN_<ACTOR>` required handing `toJSON(secrets)` — the whole repository secret store — to
  the deploy job, which is not a trade worth a display name on the Vercel dashboard. The GitHub
  Deployment record and the run link already identify who deployed.

## Routing and the sidebar

`src/docs.ts` holds the whole route table. `resolveRoute` maps a pathname and a hostname to one of
three outcomes: the download page at `/`, a bundled doc at its own path, or not-found. One deploy
serves an environment's two hosts: on a `docs.` host the root is the docs index, and the sidebar's
download link leaves for the `download.` host beside it (`docs.zk.money` for `download.zk.money`,
`docs.staging.zk.money` for `download.staging.zk.money`); everywhere else (the download hosts,
previews, localhost) the root is the download page. The build writes one HTML file per entry in that
table (see Prerendering below), so the filesystem answers every real route. `vercel.json` hands what
is left — except `/assets/`, which keeps its own 404 so a missing hashed file cannot be cached as
HTML for a year — to `not-found.html`. Both the files and the fallback come from the same table, so
the CDN cannot drift out of step with the deployment.

The one route the CDN does decide is a docs host's root. The filesystem has a single `index.html`,
and it is the download page, so `docs.zk.money/` would otherwise answer with the download page's
title, description and canonical link — and keep them after React swaps in the docs index, because
the app rewrites only the body and `document.title`. `vercel.json` therefore carries a permanent
(308) redirect from `/` to `/docs` conditioned on the host, for `docs.zk.money` and
`docs.staging.zk.money`; the download hosts, previews and localhost keep the download page at their
root. It is a redirect and not a rewrite because Vercel evaluates redirects before the filesystem and
rewrites only after it: a rewrite for `/` would lose to the file. `resolveRoute` keeps the same rule
for the app, so the two never disagree on what a docs host's root is, and the prerender — which has
no hostname — still snapshots `/` as the download page with a `/` download link; React replaces both
on mount with the host-aware route and link. `test/hosting.test.ts` evaluates the routes
`vercel build` derives from `vercel.json` (through the same `@vercel/routing-utils` transform) over
the files the prerender emits, and checks that on every host and every path what a crawler reads is
the page the app mounts there.

The sidebar comes from the same table. Every entry carries a required `nav` field with its group and
its label, and `docNav()` derives the sidebar from those fields. A page therefore cannot exist
unlisted, and the sidebar cannot list a page that does not resolve. Adding a page is one entry in
`DOC_PAGES`. `test/routes.test.ts` pins the route list and the sidebar shape literally, so adding or
removing a page is a deliberate edit rather than a silent one.

The cost of that arrangement is a soft 404: an unknown path answers HTTP 200 with the not-found
body. That body is `not-found.html`, which carries `robots: noindex` in its markup rather than
adding it from JavaScript, so a crawler that never runs the app still sees it. A real 404 status
would need either a per-route rewrite list in `vercel.json` — the second list this design exists to
remove — or a serverless function. Neither is worth it at this size.

## Prerendering

The docs are static markdown behind a client-rendered app, which for a long time meant every URL
served the same empty shell titled "Download zk.money Desktop". Anything that does not run
JavaScript — most LLM crawlers, link unfurlers, a share of search indexing — saw no documentation at
all. `prerender()` in `vite.config.ts` fixes that after the client build: it loads
`src/prerenderEntry.tsx` through Vite's SSR loader (so `?raw` imports resolve exactly as they do in
the browser build), renders each route with `renderToStaticMarkup`, and writes it into the built
shell with its own `<title>`, description and canonical link. React replaces `#root` on mount, so
this changes nothing for people with JavaScript.

Canonical links name each half's own origin: the download page at `VITE_DOWNLOAD_ORIGIN` (default
`https://download.zk.money`) and every route at `VITE_SITE_ORIGIN` (default `https://docs.zk.money`),
which is also where `robots.txt` points the sitemap and where `llms.txt` links. `/` is a different
page on each host, so one origin for both would declare them equivalent. `renderSite()` in
`src/prerenderPlugin.ts` is the pure part — the whole file set from the rendered routes and the two
origins — and `test/prerender.test.ts` pins it with each origin overridden on its own.

Everything it emits comes from `DOC_PAGES`, so there is still only one list: `robots.txt`,
`sitemap.xml`, `llms.txt` (an index) and `llms-full.txt` (the same prose the markdown already is).
The FAQ's conditional route is respected without special-casing — a build with no rendered entries
simply has no FAQ line in the sitemap.

Descriptions are derived from each page's opening paragraph rather than authored, so adding a page
still needs no second piece of copy and a description cannot drift from its page. The trade is that
a page whose first paragraph does not stand alone gets a weak description; `describe()` in
`src/prerenderEntry.tsx` is where to change that if it becomes worth authoring them.

The rewrite and the prerender are coupled: pointing the fallback at `not-found.html` is only safe
because the real routes exist as files. So the plugin throws when the route table renders nothing,
which fails the build rather than shipping a site where every path falls through to not-found.

## Docs content

Product documentation lives in `content/` as plain markdown and is bundled at build time (`?raw`).
`marked` runs with no sanitizer because every source document is committed to this repository.
Anything bundled here must stay repository-committed for that to hold.

`scripts/ci-plan.mjs` names these paths as bundled documentation, so a content-only change still resolves to this package and runs its declared checks; ordinary markdown remains documentation-only and schedules no package task.

Review notes live in the content as HTML comments (`<!-- CONFLICT: ... -->`, `TODO`, `NAMING`, and
so on). They do not show on the page but they ship in its source, so the production build refuses
while any remain: the `docs-review-comment-guard` plugin in `vite.config.ts` fails `vite build` when
`VERCEL_ENV=production` (set only by the `main` deploy's `vercel build --target=production`) and any
file under `content/` contains `<!--`, listing every site. PR previews, the staging slot, CI's own
build check and local builds are unaffected. `src/reviewComments.ts` holds the logic;
`test/reviewComments.test.ts` pins it.

The FAQ is the one page that is not a markdown file. `content/faq.json` is a list of
`{ id, status, question, answer }` entries; `src/faq.ts` checks the shape (non-empty list, kebab-case
unique ids, `status` of `draft` or `published`, no blank question or answer) and renders the list as one markdown document, so the page goes
through the same pipeline, sidebar and link check as every other doc. Adding, removing or reordering
a question is an edit to one entry. Answers are markdown, and review flags live in them as HTML
comments, as in the other pages. A production build renders `published` entries only. A build with
`VITE_DOCS_SHOW_DRAFTS=true` — the PR-preview build in `ci-vercel-pages.yml`, and `vite dev` — renders
drafts too, each heading labelled "Draft" and the page opening with a note; production and staging
build inside `vercel build`, which never sets the flag, so a missing flag hides drafts (`src/env.ts`).
The `/docs/faq` route and its sidebar link exist only while at least one entry renders; with none, the
path is not-found, which keeps the rule that no page exists unlisted. `test/faq.test.ts` and
`test/routes.test.ts` pin the shape check and both sides of the gate.

## The desktop app pages

`content/desktop.md` and `content/how-it-works.md` used to live in `packages/web-wallet-desktop/` as
USER-GUIDE.md and HOW-IT-WORKS.md, imported here verbatim. They moved because this site was their
only reader: the installer's `build.files` and `extraResources` never included them, and nothing in
the app links to them. Keeping them there meant no user-facing copy could be edited without touching
another package. Those two files are now pointers to the published pages.

The download-verification commands in `content/desktop.md` are pinned to `verifyCommand()` in
`src/platform.ts` and must stay byte-identical; the page is the canonical copy.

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
