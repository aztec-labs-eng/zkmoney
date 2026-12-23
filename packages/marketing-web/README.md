# @obsidion/marketing-web

The zk.money marketing site, meant for the apex host **zk.money**. One static page and four waitlist pages, built from the Paper file "Marketing Website": the hero with its dollar portal, tags, Invest, paylinks, Savings, receiving, private by default, the two ways to start, adding money from other networks, passkeys, Oxide, the FAQ, a closing call to action and the footer. Each section has a desktop and a phone layout. Account calls to action leave for the web wallet at `wallet.zk.money`, early-access ones for the waitlist pages; everything that needs more words links to the product docs at `docs.zk.money`. The HTML names prod, and on staging `mountMetrics` moves the wallet and docs links to `wallet.staging.zk.money` and `docs.staging.zk.money`.

Plain HTML and CSS with progressive enhancement. `src/main.ts` runs the analytics pings, the phone menu, reveal-on-scroll and the darker nav on scroll, then mounts each section's script from `src/home/sections.ts`. Each section keeps its styles, copy and script together in `src/home/<section>/<section>.{css,copy.ts,ts}`, beside any module only it uses. `src/home/shared/` holds what several sections use: `base.css`, the nav's styles, and the tab and motion helpers. The page reads and links with JavaScript off, and every animation stops under `prefers-reduced-motion`. Tokens, radii and the Sen font mirror `@obsidion/web-ds`, copied rather than imported so this site needs no workspace build before `pnpm dev`.

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm preview    # Serve dist/
pnpm test       # vitest run (sandbox-free; parses index.html)
pnpm typecheck  # tsc --noEmit
```


## What the test pins

`test/page.test.ts` reads `index.html` filled with its copy and checks that every outbound link is https to a known host, every in-page anchor resolves, every wallet call to action opens the wallet, every referenced image and font exists in `public/`, the social card metadata is absolute, the FAQPage data matches the FAQ, and the copy avoids spaced pay-link wording and keeps money out of button labels.

## Assets

- The hero portal (`src/home/hero/portal.ts`) is a three.js scene: extruded Sen dollar signs drift toward a quiet light seam, a steel box with a smoked glass door closes around each one, and its corners and dial lock on as it crosses the seam. The dollars stay whole and visible behind the glass, without a bloom or sparkle stage. There is no flash when a box crosses, only a faint glint on its rims. `src/home/hero/hero.ts` loads it after the page's `load` event, so it never delays the first paint. Until it starts, and without WebGL2 or with reduced motion, the hero shows `public/home/portal-start*.webp`, captures of its first frame.
- `public/home/*.webp` are the 3D renders and the app screen exported from the Paper file.
- `public/fonts/Sen-VariableFont.ttf` is the brand font from `packages/design-system/fonts`.
- `public/favicon.png` and `public/og.png` are the wallet's own.

## Copy sources

Every word on the page except the zk.money wordmark lives in `src/copy.ts`, which gathers each section's `src/home/<section>/<section>.copy.ts`. `index.html` names each one as `{{path}}`, and a Vite plugin fills them in at build time, so the built page still reads without JavaScript.

Claims on the page are restricted to what the product docs in `packages/docs/content` state: self-custody, the privacy boundary at the Ethereum edge, the passkey providers and the no-recovery rule, the Savings rate being variable, the launch per-transaction limit, and the deposit and withdrawal assets. Keep it that way: a feature that only exists behind a flag or on one network does not belong here until the docs describe it.

## Hosting

The apex distribution serves `dist/` from an S3 bucket (`iac/websites`): `zk.money` and `www.zk.money` on prod, `staging.zk.money` on staging. Short links (`/p`, `/r`, `/s`, `/connect`, `/pay/<tag>`) never reach the site; the distribution redirects them to the wallet. A donation link's share page (`/d?to=…&title=…`) is written by the distribution too, and frames the site's own donation card, `/xcard/donate/` (`src/xcard/`): the total a link has raised and a Donate button that opens the tier's wallet. Unknown paths answer 404 with the site's own page, `not-found.html` (`src/notFound/`). S3 serves no folder index, so the distribution's function maps each folder page (`/welcome-back/`, the waitlist pages) to its `index.html` through `FOLDER_PAGES` in `iac/modules/apex-tier/function/apex-site.js`; a new folder page needs an entry there and an apply of `iac/websites`.

The past-user offer, `/welcome-back/` (`src/pastUsers/`), tells a past zk.money user how many $10 paylinks are left and sends them to the tier's wallet at `/?welcome-back`, which opens the past-user check. The link carries the visit's tags, as the site's other wallet links do. It reads the count from the tier's account service, `account.<tier>/domain/eligibility/links`, every 30 seconds. Without a count it hides the number and keeps the button. `test/pastUsers/` pins the count states, what the page shows for each, its refresh rules, the tier hosts and the notice that comes before the button.

The waitlist pages (`src/waitlist/`) are a general list at `/waitlist/`. Campaign lists at `/mobile-app/`, `/card/` and `/beta/` stay in source for their later launch, and are not in the launch build or sitemap. The general list asks which visible campaigns a visitor wants, and `?interest=app`, `?interest=card` or `?interest=beta` start one selected; each campaign page takes an email for its own list, and the Card page also asks for a region. No waitlist page links to another list after a sign-up. `src/cardPromo.ts` is false while the Card is on legal hold: its page and logic stay in place, but its homepage entry points and interest option are hidden, and the general list submits only visible interests. The homepage's early-access strip, phone menu, closing section and footer open the general list. A sign-up goes through `submitSignup` in `src/waitlist/signup.ts`, which posts the closed form body to `POST /v1/waitlist` on the tier's API and fires its joined ping after a 204. The inputs have no `name` and the form no `action`, so without JavaScript a submit only reloads the page and the email never lands in a URL. `test/waitlist/` pins the form's checks and states, and that a submit without JavaScript sends nothing.

The `Deploy Websites` workflow (`.github/workflows/deploy-websites.yml`) publishes it with `.github/scripts/marketing-web-publish.sh <target>`: a push to `main` publishes staging, and prod is an approved manual dispatch. By hand:

```shell
pnpm --filter @obsidion/marketing-web build
AWS_PROFILE=zkmoney-staging .github/scripts/marketing-web-publish.sh staging
```

Hashed `assets/` are cached for a year; everything else, `index.html` included, revalidates on every load.

## Analytics

`src/metrics.ts` sends identifier-free pings (page view with its closed traffic source and referrer, call-to-action clicks, sections seen) through the wallet's `/svc/usage` proxy to PostHog, and carries the visit's source onto wallet links. The tag picker sends its result and suggestion position, never the tag; the waitlist sends its joined event after a 204, never the email or free-text suggestion. The API forwards only the events and values on its allowlist (`packages/backend/zkmoney-api/src/routes/events.ts`), so a new event or `data-cta` value must join it too; `test/metrics.test.ts` mirrors the `cta` enum.
