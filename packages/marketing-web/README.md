# @obsidion/marketing-web

The zk.money marketing site, meant for the apex host **zk.money**. One static page: hero, feature beats, the privacy comparison, passkeys, how it works, plain facts, FAQ and a closing call to action. Every call to action leaves for the web wallet at `wallet.zk.money`; everything that needs more words links to the product docs at `docs.zk.money`.

Plain HTML and CSS with a few lines of progressive enhancement (`src/main.ts`: the phone menu, reveal-on-scroll and the film dialog). The page reads and links with JavaScript off, and with reduced motion the scenes show their end state. Tokens, radii and the Sen font mirror `@obsidion/web-ds`, copied rather than imported so this site needs no workspace build before `pnpm dev`.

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

- `public/media/film-sound.mp4` is cut from `tutorials/all-in-one-place/preview-1080p.mp4` and stops at 36.5s, before an end card that still points at the retired launch host. It is H.264 at 1280 wide with `+faststart` and a `.jpg` poster, and plays only from the hero's "Watch the film" dialog. Re-cut when the film changes.
- The layout follows the Figma file "Marketing Website" (key `o46pmJDvjFSsAioCcu96ch`), frame "[Desktop] Landing Page" (`5:56`); the phone hero follows "[Mobile] Landing Page" (`57:325`). Sections the frame does not draw (the payment link and deposit beats, the privacy comparison, passkeys, the FAQ and the closing call to action) reuse its panels and cards.
- `public/hero/coins.png` (the coin ring) and `public/hero/glow.svg` (the hero glow) are exported from that frame, as are `public/illustrations/envelope.png` (the feature illustration), the `public/icons/*.svg` glyphs and the four notched card shapes in `public/facts/`.
- The payment link, deposit, privacy and passkey beats keep CSS and SVG scenes in `index.html` (`.scene`, one idea each, sized in container-query units so they scale with the column). Each loop holds its end state, and reduced motion jumps straight to it.
- `public/screens/home.jpg` is the hero's still: the wallet's Home screen captured by `tutorials/all-in-one-place/capture.mjs` from the ui-capture demo server: fixture data, no real accounts, no real funds. The page says so in its caption and footer. Re-capture there and re-export at 1600px wide when the wallet UI changes.
- `public/fonts/Sen-VariableFont.ttf` is the brand font from `packages/design-system/fonts`.
- `public/favicon.png`, `public/og.png` and `public/earn-coin.webp` are the wallet's own.

## Copy sources

Claims on the page are restricted to what the product docs in `packages/desktop-download-web/content` state: self-custody, the privacy boundary at the Ethereum edge, the passkey providers and the no-recovery rule, the Savings rate being Sky's and variable, the launch per-transaction limit, and the deposit and withdrawal assets. Keep it that way: a feature that only exists behind a flag or on one network does not belong here until the docs describe it.

## Hosting

Static output, deployable the same way as `packages/desktop-download-web` (prebuilt Vercel deploy from a workflow, with the apex and a staging host attached). `vercel.json` pins the build and the immutable cache headers. No deploy workflow exists yet; adding one is a `.github/**` change under CODEOWNERS review.

There is no analytics code on this page. Vercel's request analytics answer "how many visits" without a beacon or a cookie; anything beyond that is a deliberate decision, not a default.
