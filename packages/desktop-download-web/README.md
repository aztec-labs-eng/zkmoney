# @obsidion/desktop-download-web

The download page for the desktop wallet, served at **download.zk.money**, and the product docs, served by the same deploy at **docs.zk.money** (on staging, `download.staging.zk.money` and `docs.staging.zk.money`). A static [Docusaurus](https://docusaurus.io/) site, dark only, themed from `@obsidion/web-ds` tokens, with self-hosted Inter for the docs and Sen for the brand and the download page.

```shell
pnpm dev        # Docusaurus dev server, with draft FAQ entries
pnpm build      # Production build to dist/
pnpm serve      # Serve dist/
pnpm test       # vitest run
pnpm typecheck  # tsc --noEmit
```

## Where the installer links come from

The page's links are **fully static** — installers are GitHub release assets, and the buttons embed
GitHub's stable permalinks (`src/releases.ts`):

```
https://github.com/aztec-labs-eng/zkmoney/releases/latest/download/<asset-name>
```

`releases/latest` is reserved for full desktop releases; other release publishers explicitly opt out.
GitHub excludes pre-releases (the staging channel) and drafts. Publishing a desktop release as latest
updates every link with no redeploy here. This
works because the artifact names carry no version (`zkmoney-desktop-mac-arm64.dmg`,
`zkmoney-desktop-mac-x64.dmg`, `zkmoney-desktop-windows-setup.exe`,
`zkmoney-desktop-linux-x86_64.AppImage` — see the desktop package.json's `build.*.artifactName`, and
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

`pnpm dev` renders the real pages; there is nothing to mock. The download and SHA256SUMS links point at the GitHub release permalinks, and the version label reads the real GitHub API. The Verify section renders only on Linux and unrecognized platforms, so on a macOS or Windows machine it is hidden by design: those installers are code-signed.

## Deploy

`Deploy Websites` (`.github/workflows/deploy-websites.yml`) builds the site with `DOWNLOAD_WEB_TARGET` set to the tier (`staging` or `production`) and publishes `dist/` to the tier's bucket. A push to `main` publishes staging; production is a manual dispatch with one approval. Hosting, the edge function and the `download` and `docs` CNAMEs live in `iac/websites` (`desktop-download-web.tf`). There are no PR previews. Docusaurus hashes everything under `assets/`, which the publish step caches as immutable.

## Routing and the sidebar

`content/` holds prose only. `docPages()` in `src/docs.ts` is the one list of pages: each entry names a file in `content/`, its route, its tab title and its sidebar group and label. `docusaurus.config.ts` hands each file its route, title and sidebar label through `markdown.parseFrontMatter`, so the markdown carries no front matter, and a file that is not in the list fails the build. `sidebars.ts` builds the sidebar from the same list, with the "Download the desktop app" link first in its group. Adding a page is one markdown file and one entry. `test/routes.test.ts` pins the route list and the sidebar shape literally, so adding or removing a page is a deliberate edit rather than a silent one.

The docs live under `/docs`, and the Privacy Policy and Terms of Use at `/privacy-policy` and `/terms`, because the Privacy Policy's own text sends readers to `docs.zk.money/terms`. The download page is `src/pages/index.tsx`, at `/`.

One deploy serves an environment's two hosts. Docusaurus writes one `index.html` per route, and CloudFront's viewer-request function maps a page path to its file and the docs host's root to `/docs/index.html`. Any other missing key, a hashed asset included, gets `not-found.html` with HTTP 404. The router in the browser renders the route the address bar names, so on a docs host `src/docsHostRoot.ts` changes `/` to `/docs` before the app hydrates. The navbar's brand opens `/docs` for the same reason. The download links leave for the build's own download host: `download.zk.money` on production, `download.staging.zk.money` on staging and `/` on a preview.

## What the build writes

Docusaurus renders every page to static HTML, so crawlers and link unfurlers that run no JavaScript read the full docs. Each doc's meta description is its opening paragraph (`describe()` in `src/llms.ts`), so adding a page needs no second piece of copy. `src/sitePlugin.ts` adds what Docusaurus does not write: `not-found.html` (a copy of its `404.html`, which carries `robots: noindex` in its markup), `robots.txt`, `llms.txt` (an index, grouped as the sidebar is) and `llms-full.txt` (every page's markdown). The sitemap is Docusaurus's, with the root listed at the download host.

`browserslist` in package.json names modern browsers. Without it Docusaurus compiles for very old ones in Babel's loose mode, which turns `[...iterator]` into a one-element array, and the enclave-images table spreads one. The build fails on a broken link or anchor. The pages name their link targets with `<span id="...">`, which `src/theme/MDXComponents.tsx` registers with the anchor check. Search is `@easyops-cn/docusaurus-search-local`, built at build time, with no third-party service. It leaves out the Privacy Policy and the Terms of Use.

## Docs content

Product documentation lives in `content/` as plain CommonMark (`markdown.format: "detect"`), so raw HTML anchors and autolinks work as written. Docusaurus renders raw HTML with no sanitizer, which is safe only because every source document is committed to this repository.

Review notes live in the content as HTML comments (`<!-- CONFLICT: ... -->`, `TODO`, `NAMING`, and so on). They do not show on the page but they ship in its source, so a production build refuses while any remain: `docusaurus.config.ts` throws when the build target is `production` and any committed file under `content/` contains `<!--`, listing every site. `DOWNLOAD_WEB_TARGET` sets the target: `production`, `staging` or `preview`. Unset builds as `preview`; any other value fails the build. Only a `production` build runs the guard and reads mainnet enclave images. `src/buildTarget.ts` reads the target and `src/reviewComments.ts` finds the comments.

The FAQ is the one page that is not a markdown file. `content/faq.json` is a list of `{ id, status, question, answer }` entries; `src/faq.ts` checks the shape (non-empty list, kebab-case unique ids, `status` of `draft` or `published`, no blank question or answer) and renders the list as one markdown document. The build writes it to `content/faq.md`, which git ignores, so the page goes through the same pipeline, sidebar and link check as every other doc. Answers are markdown, and review flags live in them as HTML comments, as in the other pages. A build renders `published` entries only, unless it is `pnpm dev` or sets `DOCS_SHOW_DRAFTS=true`; then it renders drafts too, each heading labelled "Draft" and the page opening with a note. `Deploy Websites` never sets the flag, so a missing flag hides drafts (`src/env.ts`). The `/docs/faq` route and its sidebar link exist only while at least one entry renders. `test/faq.test.ts` and `test/routes.test.ts` pin the shape check and both sides of the gate.

`content/run-an-enclave.md` asks for the live enclave-images table with an empty `<div data-enclave-images>`. `src/theme/MDXComponents.tsx` renders `src/EnclaveImagesTable.tsx` there, which reads its sources in the browser.

## The desktop app pages

`content/desktop.md` and `content/how-it-works.md` used to live in `packages/web-wallet-desktop/` as
USER-GUIDE.md and HOW-IT-WORKS.md, imported here verbatim. They moved because this site was their
only reader: the installer's `build.files` and `extraResources` never included them, and nothing in
the app links to them. Keeping them there meant no user-facing copy could be edited without touching
another package.

The download-verification commands in `content/desktop.md` are pinned to `verifyCommand()` in
`src/platform.ts` and must stay byte-identical; the page is the canonical copy.

## Measuring readership

There is no analytics code on these pages, and adding some is a deliberate no.

The number the launch experiment needs is a daily count of visits to `/docs/*` — whether anybody
reads the documentation at all. The distribution's CloudFront reports answer that with no code, no
beacon and no cookie, which matters on pages whose subject is what the product can see about you.

What is NOT available at any price here is the _fraction_ of new accounts that read the docs. That
needs an identifier that spans two origins and survives a tab close, which the wallet's analytics
consent wording rules out.
