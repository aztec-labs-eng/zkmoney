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

`test/page.test.ts` reads `index.html` and checks that every outbound link is https to a known zk.money host or GitHub, every in-page anchor resolves, every primary button opens the wallet, every referenced image and font exists in `public/`, the social card metadata is absolute, and the copy keeps the repository's spelling and "funds" rules.

## Assets

- `public/media/film-sound.mp4` is cut from `tutorials/all-in-one-place/preview-1080p.mp4` and stops at 36.5s, before an end card that still points at the retired launch host. It is H.264 at 1280 wide with `+faststart` and a `.jpg` poster, and plays only in the film dialog. Re-cut when the film changes.
- `public/media/film-still.jpg` is the film frame (`tutorials/all-in-one-place/shots/02-t5.5.png`, 1920 wide) the page shows above the features: the wallet's Home screen in demo mode, with fixture data. Its caption is part of the frame.
- The hero card is markup with demo values. `src/vault.ts` flips it between "You see" and "Everyone else sees", scrambling each field into hex and back. Without JavaScript, or with reduced motion, it stays on "You see".
- `public/icons/*.svg` (icons and the QR illustration) are exported from the Figma file.
- `public/fonts/Sen-VariableFont.ttf` is the brand font from `packages/design-system/fonts`.
- `public/favicon.png`, `public/og.png` and `public/earn-coin.webp` are the wallet's own.

## Copy sources

Claims on the page are restricted to what the product docs in `packages/desktop-download-web/content` state: self-custody, the privacy boundary at the Ethereum edge, the passkey providers and the no-recovery rule, the Savings rate being variable, the launch per-transaction limit, and the deposit and withdrawal assets. Keep it that way: a feature that only exists behind a flag or on one network does not belong here until the docs describe it.

## Hosting

Static output, deployable the same way as `packages/desktop-download-web` (prebuilt Vercel deploy from a workflow, with the apex and a staging host attached). `vercel.json` pins the build and the immutable cache headers. No deploy workflow exists yet; adding one is a `.github/**` change under CODEOWNERS review.

## Analytics

`src/metrics.ts` sends identifier-free pings (page view with its traffic source, call-to-action clicks, film opens) through the wallet's `/svc/usage` proxy to PostHog, and carries the visit's source onto wallet links. Events, values and the dashboard: [Marketing site](../../docs/analytics/dashboards.md#9-marketing-site). A new `data-cta` value must also join the API's `cta` enum (`packages/backend/zkmoney-api/src/routes/events.ts`), which `test/metrics.test.ts` mirrors.
