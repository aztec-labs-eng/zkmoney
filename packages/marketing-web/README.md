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

Claims on the page are restricted to what the product docs in `packages/docs/content` state: self-custody, the privacy boundary at the Ethereum edge, the passkey providers and the no-recovery rule, the Savings rate being variable, the launch per-transaction limit, and the deposit and withdrawal assets. Keep it that way: a feature that only exists behind a flag or on one network does not belong here until the docs describe it.

## Hosting

The apex distribution serves `dist/` from an S3 bucket (`iac/websites`): `zk.money` and `www.zk.money` on prod, `staging.zk.money` on staging. Short links (`/p`, `/r`, `/s`, `/connect`, `/pay/<tag>`) never reach the site; the distribution redirects them to the wallet. A donation link's share page (`/d?to=…&title=…`) is written by the distribution too, and frames the site's own donation card, `/xcard/donate/` (`src/xcard/`): the total a link has raised and a Donate button that opens the tier's wallet. Unknown paths 404.

The past-user offer, `/welcome-back/` (`src/pastUsers/`), tells a past zk.money user how many $10 paylinks are left and sends them to the tier's wallet at `/?welcome-back`, which opens the past-user check. The link carries the visit's tags, as the site's other wallet links do. It reads the count from the tier's account service, `account.<tier>/domain/eligibility/links`, every 30 seconds. Without a count it hides the number and keeps the button. `test/pastUsers/` pins the count states, what the page shows for each, its refresh rules, the tier hosts and the notice that comes before the button.

The app waitlist, `/mobile-waitlist/` (`src/waitlist/`), collects emails for early invites to the iPhone and Android app. The form posts `{ email, source, website }` as CORS-simple text to zkmoney-api at `api.zk.money/v1/waitlist` from zk.money and `api.staging.zk.money/v1/waitlist` from any other host, so a local page never writes to prod. The API stores one row per email in `waitlist_signups` and answers the same for a new and a listed email. The backend WAF allows each IP 20 posts every 5 minutes. `source` is the visit's traffic source from `src/metrics.ts`, and `website` is a hidden field that only bots fill. The phones show the dark mobile frames Notifications, Portfolio and Receive from the Accounts page of the Paper file "Web Wallet · NEW", exported at 2x to `public/media/app-*.webp`. Re-export them when that page changes. Unlike the main page, the selling points describe the app before its docs do: three carry a Coming soon tag. `test/waitlist/` pins the request, the form's states and the page's markup. To read the list: `SELECT email, source, created_at FROM waitlist_signups ORDER BY created_at` on the tier's zkmoney-api database.

The `Deploy Websites` workflow (`.github/workflows/deploy-websites.yml`) publishes it with `.github/scripts/marketing-web-publish.sh <target>`: a push to `main` publishes staging, and prod is an approved manual dispatch. By hand:

```shell
pnpm --filter @obsidion/marketing-web build
AWS_PROFILE=zkmoney-staging .github/scripts/marketing-web-publish.sh staging
```

Hashed `assets/` are cached for a year; everything else, `index.html` included, revalidates on every load.

## Analytics

`src/metrics.ts` sends identifier-free pings (page view with its traffic source, call-to-action clicks, film opens) through the wallet's `/svc/usage` proxy to PostHog, and carries the visit's source onto wallet links. The API forwards only the events and values on its allowlist (`packages/backend/zkmoney-api/src/routes/events.ts`), so a new event or `data-cta` value must join it too; `test/metrics.test.ts` mirrors the `cta` enum.
