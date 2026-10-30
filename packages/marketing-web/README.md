# @obsidion/marketing-web

The zk.money marketing site, meant for the apex host **zk.money**. One static page: hero, feature beats, the privacy comparison, passkeys, how it works, plain facts, FAQ and a closing call to action. Every call to action leaves for the web wallet at `wallet.zk.money`; everything that needs more words links to the product docs at `docs.zk.money`.

Plain HTML and CSS with a few lines of progressive enhancement (`src/main.ts`: the phone menu, reveal-on-scroll, the nav state, clip playback, the film dialog and the motion touches). The page reads and links with JavaScript off: the clip has a poster, and with reduced motion it waits for a tap instead of looping. Tokens, radii and the Sen font mirror `@obsidion/web-ds`, copied rather than imported so this site needs no workspace build before `pnpm dev`.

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
- The layout follows the Figma file "Marketing Website" (key `o46pmJDvjFSsAioCcu96ch`), frame `73:3034`; the phone hero follows "[Mobile] Landing Page" (`57:325`). Sections and copy follow the frame exactly; it is the source of truth for both.
- `public/media/hero-loop.mp4` and `film-sound.mp4` are cut from `tutorials/all-in-one-place/preview-1080p.mp4`: the muted hero loop keeps the five feature beats (3.6s to 28.6s) and the film with sound stops at 36.5s, before an end card that still points at the retired launch host. Both are H.264 at 1280 wide with `+faststart` and a `.jpg` poster. Re-cut when the film changes.
- `public/hero/coins.png` (the coin ring), `public/hero/glow.svg`, the `public/icons/*.svg` glyphs, the QR under `public/qr/` and the four notched card shapes in `public/facts/` are exported from the frame. The illustration cards beside the beats (the tag field, the QR card, the savings chart) are CSS.
- Motion is progressive: cards lift on hover, sections reveal in a stagger, the tag types itself, the savings bars grow, the coin ring drifts with the scroll and the nav marks the section in view. Reduced motion shows every piece at rest.
- `public/fonts/Sen-VariableFont.ttf` is the brand font from `packages/design-system/fonts`.
- `public/favicon.png`, `public/og.png` and `public/earn-coin.webp` are the wallet's own.

## Copy sources

Claims on the page are restricted to what the product docs in `packages/desktop-download-web/content` state: self-custody, the privacy boundary at the Ethereum edge, the passkey providers and the no-recovery rule, the Savings rate being Sky's and variable, the launch per-transaction limit, and the deposit and withdrawal assets. Keep it that way: a feature that only exists behind a flag or on one network does not belong here until the docs describe it.

## Hosting

Static output, deployable the same way as `packages/desktop-download-web` (prebuilt Vercel deploy from a workflow, with the apex and a staging host attached). `vercel.json` pins the build and the immutable cache headers. No deploy workflow exists yet; adding one is a `.github/**` change under CODEOWNERS review.

There is no analytics code on this page. Vercel's request analytics answer "how many visits" without a beacon or a cookie; anything beyond that is a deliberate decision, not a default.
