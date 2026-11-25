# @obsidion/marketing-web

The zk.money marketing site, meant for the apex host **zk.money**. One static page, built from the Figma file `Marketing-Website` (frame `[Desktop] Landing Page`): a full-screen hero, film still, three feature steps, the privacy comparison, passkeys, how it works, FAQ and a closing call to action. Every call to action leaves for the web wallet at `wallet.zk.money`; everything that needs more words links to the product docs at `docs.zk.money`.

Plain HTML and CSS with a few lines of progressive enhancement (`src/main.ts`: the analytics pings, the phone menu, reveal-on-scroll, the darker nav on scroll, the film dialog and the hero card's view flip in `src/vault.ts`). The page reads and links with JavaScript off. Tokens, radii and the Sen font mirror `@obsidion/web-ds`, copied rather than imported so this site needs no workspace build before `pnpm dev`.

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm preview    # Serve dist/
pnpm test       # vitest run (sandbox-free; parses index.html)
pnpm typecheck  # tsc --noEmit
```

## What the test pins

`test/page.test.ts` reads `index.html` filled with its copy and checks that every outbound link is https to a known zk.money host or GitHub, every in-page anchor resolves, every primary button opens the wallet, every referenced image and font exists in `public/`, the social card metadata is absolute, and the copy keeps the repository's spelling and "funds" rules.

## Assets

- `public/media/film-sound.mp4` is cut from `tutorials/all-in-one-place/preview-1080p.mp4` and stops at 36.5s, before an end card that still points at the retired launch host. It is H.264 at 1280 wide with `+faststart` and a `.jpg` poster, and plays only in the film dialog. Re-cut when the film changes.
- `public/media/film-still.jpg` is the film frame (`tutorials/all-in-one-place/shots/02-t5.5.png`, 1920 wide) the page shows above the features: the wallet's Home screen in demo mode, with fixture data. Its caption is part of the frame.
- The hero card is markup with demo values. `src/vault.ts` flips it between "You see" and "Everyone else sees", scrambling each field into hex and back. Without JavaScript, or with reduced motion, it stays on "You see".
- `public/icons/*.svg` (icons and the QR illustration) are exported from the Figma file.
- `public/fonts/Sen-VariableFont.ttf` is the brand font from `packages/design-system/fonts`.
- `public/favicon.png`, `public/og.png` and `public/earn-coin.webp` are the wallet's own.

## Copy sources

Every word on the page except the zk.money wordmark lives in `src/copy.ts`. `index.html` names each one as `{{path}}`, and a Vite plugin fills them in at build time, so the built page still reads without JavaScript.

Claims on the page are restricted to what the product docs in `packages/desktop-download-web/content` state: self-custody, the privacy boundary at the Ethereum edge, the passkey providers and the no-recovery rule, the Savings rate being variable, the launch per-transaction limit, and the deposit and withdrawal assets. Keep it that way: a feature that only exists behind a flag or on one network does not belong here until the docs describe it.

## Hosting

The apex distribution serves `dist/` from an S3 bucket (`iac/apex`): `zk.money` and `www.zk.money` on prod, `staging.zk.money` on staging. Short links (`/p`, `/r`, `/connect`, `/pay/<tag>`) never reach the site; the distribution redirects them to the wallet. A donation link's share page (`/d?to=…&title=…`) is written by the distribution too, and frames the site's own donation card, `/xcard/donate/` (`src/xcard/`): the total a link has raised and a Donate button that opens the tier's wallet. `VITE_XCARD_L1_RPC_URL` and `VITE_XCARD_PROFILE_URL` override the card's Ethereum RPC and config profile. Unknown paths 404.

Deploy with the `Deploy Marketing Web` workflow (`.github/workflows/deploy-marketing-web.yml`), which builds and runs `.github/scripts/marketing-web-publish.sh <target>`. A push to `main` that touches the site deploys staging; prod is a manual dispatch. By hand:

```shell
pnpm --filter @obsidion/marketing-web build
AWS_PROFILE=zkmoney-staging .github/scripts/marketing-web-publish.sh staging
```

Hashed `assets/` are cached for a year; everything else, `index.html` included, revalidates on every load.

### PR previews

A same-repository PR into `main` that touches this package gets a preview at `https://staging.zk.money/previews/marketing-pr-<n>/index.html`, linked in a PR comment. `ci-marketing-web-preview.yml` builds it with `--base=/previews/marketing-pr-<n>/`, `deploy-marketing-web-preview.yml` publishes it, and `cleanup-marketing-web-preview.yml` deletes it when the PR closes. The URL needs `index.html`: the bucket serves no folder index. The logo links to the staging site, not the preview. By hand:

```shell
export AWS_PROFILE=zkmoney-staging
# publish
pnpm --filter @obsidion/marketing-web build --base=/previews/marketing-pr-<n>/
.github/scripts/marketing-web-publish.sh staging marketing-pr-<n>
# delete
aws s3 rm --recursive "s3://$(packages/tooling/deployctl/bash/shared/read_ssm_facts.sh staging apex/bucket)/previews/marketing-pr-<n>/"
```

## Analytics

`src/metrics.ts` sends identifier-free pings (page view with its traffic source, call-to-action clicks, film opens) through the wallet's `/svc/usage` proxy to PostHog, and carries the visit's source onto wallet links. The API forwards only the events and values on its allowlist (`packages/backend/zkmoney-api/src/routes/events.ts`), so a new event or `data-cta` value must join it too; `test/metrics.test.ts` mirrors the `cta` enum.
