# @obsidion/launch-campaign-web

The zk.money waitlist campaign (React + Vite): landing page, post-signup tag sharing, and the queue
actions hub with its verify, share and invite flows.

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm test       # Vitest
pnpm typecheck  # tsc --noEmit
```

Deploys to Vercel with zero config (framework auto-detected as Vite, output dir `dist/`).

The design system (`@obsidion/web-ds`) is consumed from source via a Vite alias and a matching
tsconfig path, the same redirection `web-wallet` and the design system's own Storybook use — so
there is no build ordering between the two packages.

## Front end only

There is no backend. Every dynamic value comes from [`src/mocks/`](./src/mocks/index.ts), which is
the single swap point at integration: its exported types are the contract a backend has to fulfil.
Real definitions land in ULT-453. `src/copy.ts` holds the user-facing strings, so campaign copy can
be diffed against the ticket without reading the components.

Three things are stubbed rather than mocked, and need real wiring:

- **X OAuth.** `VITE_X_OAUTH_URL` is redirected to when set; unset, the CTA hops straight to the
  post-signup screen. The real flow needs a client id and a server-side callback that returns the
  handle.
- **Notifications-prompt persistence.** Held in `localStorage`, so the one-time prompt reappears on
  a new device or after a cache clear. It belongs on the user record server-side.
- **The share card in the X post.** X's web intent cannot attach an image, so the card travels as
  the referral link's preview: `invite.zk.money` has to serve it as that page's OG image. The
  in-app `ShareCard` is the preview only.

## Reaching every state

Every state in the specs is reachable without a backend. In a dev build (or any build with `?dev=1`)
the **states** button bottom-right lists them all as links. The underlying URL params:

| Param       | Values                                                                        |
| ----------- | ----------------------------------------------------------------------------- |
| `screen`    | `landing` \| `onTheList` \| `queue`                                           |
| `overlay`   | `notifications` \| `shareTag` \| `invite` \| `verifyZkMoney` \| `verifyAztec` |
| `verified`  | comma-separated `pastZkMoney`, `aztecSale`; empty (`verified=`) means none    |
| `shared`    | `1` \| `0` — whether the tag has been shared                                  |
| `joined`    | referral count on the invite row                                              |
| `notifSeen` | `1` \| `0` — force or clear the first-arrival prompt                          |
| `lookup`    | `notFound` \| `oneRole` \| `twoRoles` — forces every address lookup           |
| `sign`      | `verified` \| `signatureFailed` \| `alreadyClaimed`                           |
| `dev`       | `1` — show the states panel in a production build                             |

Without a `lookup` override, the outcome comes from the address itself — see `ADDRESS_FIXTURES` in
the mocks module (the dev panel copies them to the clipboard). Any address outside the fixtures
resolves to "Role not found".

## Basic auth

Optional site-wide HTTP basic auth (`middleware.ts` on Vercel, the `devAuth` Vite plugin locally).
Off by default; enable by setting the `BASIC_AUTH_USER` and `BASIC_AUTH_PASS` envs (on Vercel, or in
`.env.local` for dev). Unset or empty `BASIC_AUTH_USER` disables the gate.

## Known design gaps

Flagged in the tickets, not invented here:

- The 3D brand renders (landing artwork, the `@` envelope, gift, role medallions) are CSS/icon
  stand-ins; the Figma assets still need exporting.
- Share-sheet platform marks for Telegram, WhatsApp, Signal, Discord and Reddit are simplified
  geometric glyphs, not the official logos.
- After dismissing the already-claimed modal on the connect-wallet path there is no address field to
  fall back to, so the warning stands alone above an empty field.
- Loading and error states are undesigned; they use minimal design-system-consistent defaults.
- The privacy strings are implemented verbatim but await sign-off (ULT-461).
