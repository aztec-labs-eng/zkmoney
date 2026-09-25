---
title: The launch campaign on the wallet's origin
---

# The launch campaign on the wallet's origin

The launch campaign (`packages/launch-campaign-web`) is served on the wallet's origin under one
path prefix: the page at `/launch`, its bundle under `/launch/assets/`, its API at `/launch/api/*`.
The wallet stays at `/`; `/svc/*` is unchanged. The campaign API stays where it is
(`api.launch.<zone>`, `iac/launch-campaign`) and is reached through the wallet's CDN. This document
records why, what was given up for it, and the rules that replace what was given up.

## Why one origin

The campaign creates the passkey and derives the master-key candidates; the wallet needs them to
enter without a second passkey prompt. Between two origins the only channels are a frame on the
wallet origin taking a `postMessage`, or a `window.opener` link. WebKit keys an embedded frame's
storage on the top-level origin, so on Safari and every iOS browser a frame's write landed where
the wallet tab never looked, and the user was prompted again. The wallet ships
`Cross-Origin-Opener-Policy: same-origin` (it needs cross-origin isolation for threaded proving),
which severs any opener channel. `requestStorageAccessFor` is Chromium-only. The one silent
hand-off on every browser is one origin.

So the campaign writes the hand-off material to the store the wallet already takes it from
(`@obsidion/passkey-web`'s `handoff/`, key `webwallet.handoff`): the passkey's public key, every
PRF candidate, the creation transports, validated by the shared schema before the write; taken
once, by the hand-off naming its credential, within ten minutes of the campaign's own stamp, under
the wallet's relying party. The deep link to
`/claim/<handle>?entry=passkey&src=campaign&cred=…&pk=…` is root-relative. Nothing is posted,
framed or acknowledged; a write that fails leaves the wallet to run its ceremony, as before.

## Where things are

| Path on the wallet host | Served by | Notes |
| --- | --- | --- |
| `/`, `/claim`, `/assets/*`, … | the wallet's bundle at the bucket root | the wallet's `security` headers policy: COOP `same-origin`, COEP `require-corp`, `X-Frame-Options: DENY`. A bare `/` on a browser holding no wallet goes to `/launch/` before the wallet boots (`visitorHome.ts`): the landing is the visitor's home |
| `/svc/*` | the wallet's svc-proxy Lambda | unchanged |
| `/launch`, `/launch/*` | the campaign's bundle in the bucket's `launch/` subtree | the `campaign` headers policy below; extension-less paths rewrite to `/launch/index.html` |
| `/launch/api/*`, `/launch/invite/*` | the campaign API origin | the edge strips `/launch`, so the API serves `/api/*` and `/invite/*` as it always did, and stamps `x-campaign-origin-verify` (KVS key `campaign-origin-secret`), `x-campaign-viewer-ip` and the viewer's `x-forwarded-host` |

The same three behaviors sit on the canonical distribution, the staging previews distribution
(`wallet-pr-<n>.staging.zk.money/launch`) and the prod-backed preview host
(`wallet-pr-<n>.preview.zk.money/launch`; its `/launch/api/*` goes to the prod API with the preview
stamp, [deploy runbook §3.7](../deploy-runbook.md#37-pr-previews)).
`iac/modules/app-tier/modules/web-wallet` owns all of it; the campaign root's old hosts
(`launch.<zone>`, `pr-<n>.launch.staging.zk.money`) answer 301 to the same path and query on the
wallet host, so invite `?ref=` links and share links in the wild keep working, and `invite.<zone>`
still lands its visitors on `/launch`.

One constant carries the prefix: `packages/launch-campaign-web/lib/sitePath.ts`. Vite's `base`,
every client fetch, the service worker's scope, the invite cookie, the OG URLs, the publish plan and
both edge functions derive from it. The campaign's dev server serves `localhost:3000/launch/`, and
the wallet's dev server proxies `/launch` there, so the local pair is one origin at `localhost:5173`
too.

Configuration follows the constant rather than a setting. The wallet bakes
`VITE_CAMPAIGN_URL=/launch` (an absolute URL only where the campaign is served elsewhere: the
desktop launcher's loopback page names the hosted one). The campaign's `VITE_SITE_ORIGIN` and the
API's `BETTER_AUTH_URL` are the wallet's origin; the campaign's URL is that origin plus `/launch`,
the SIWE domain is its host. `VITE_WALLET_URL` is an override for local work only. The better-auth
session cookie and the invite cookie carry `Path=/launch`: the wallet never reads cookies, and a
wallet request never carries theirs.

## What was given up

Two origins were a security boundary: a script injected into the campaign could not read the
wallet's `localStorage`, its IndexedDB, its OPFS PXE store or its cached keys. On one origin it
can. A campaign XSS is a wallet XSS. The campaign is the smaller, faster-moving, more
third-party-laden of the two apps (Reown's wallet catalog, the OG card CDN, an eligibility prover),
which is exactly why it had its own origin.

The mitigations below replace the boundary. None of them is as strong as it was; together they are
what keeps the trade honest.

## The rules that replace it

**Content-Security-Policy on `/launch/*`.** The load-bearing directive is
`script-src 'self' 'wasm-unsafe-eval'`: the bundle alone runs, plus WebAssembly for the eligibility
prover; no inline script, no third-party script origin, no `eval`. `object-src 'none'`,
`base-uri 'self'`, `form-action 'self'` and `frame-ancestors 'none'` close the other script
vectors. Styles admit `'unsafe-inline'` (React and Reown's web components set inline styles);
images, connections, frames and fonts stay open to `https:` because Reown's catalog and the OG card
CDN are third-party hosts not worth enumerating, and none of them can run script. The policy lives
in `iac/modules/app-tier/modules/web-wallet/main.tf` (`local.campaign_csp`) and, for the
prod-backed preview host, in `preview-host/function/viewer-response.js`; a change to one is a
change to both.

**No COOP/COEP on `/launch/*`.** The campaign never needed cross-origin isolation (its prover runs
single-threaded in a worker), and the OG card CDN and Reown's assets carry no CORP header, so
`require-corp` would blank them. The wallet keeps both on every response of its own. A COOP
`same-origin` page navigating to a non-COOP page on the same origin is a browsing context group
swap, which nothing here relies on.

**No inline script in the campaign.** `index.html` carries only Vite's module script; the OG
placeholders are filled at build time. A future inline script needs a nonce or a hash in the
policy, and a review.

**Dependencies are the attack surface.** A dependency added to `packages/launch-campaign-web` now
ships on the wallet's origin. Treat it as a wallet dependency: pin it, read its install scripts,
and prefer a smaller one. The campaign's `tests/importGraph.test.ts` keeps `src/api/` and
`@obsidion/passkey-web` out of each other; it says nothing about npm.

**The stamp and the curtain.** `/launch/api/*` carries the campaign's origin stamp from the wallet
distribution's KVS, so the API keeps refusing traffic that skipped an edge and keeps keying its
per-IP limits on the viewer. Basic auth is the wallet host's, one credential for both apps; the two
campaign paths that stay public are `GET`/`HEAD` of `/launch/og.png` (the crawler behind a shared
card) and every method of `/launch/api/admission/verify` (the desktop wallet asks it from its own
origin). The wallet's WAF ACL rate-limits `/launch/api/` and `/launch/invite/` beside `/svc/`, and
counts rather than blocks the managed body-size rule the eligibility proofs exceed.

**The hand-off store trusts the schema, not the writer.** The wallet validates what it reads with
the same validator the campaign wrote with, takes material for its own relying party only, once,
within ten minutes of the stamp, and lets its anchors decide what the material is worth
([Anchors on the web](../account/secret-key.md#anchors-on-the-web)). A script on the origin can
write the store; it could equally read the cached key, so the store adds no new exposure.

## Operating it

The move itself, staging then production, is [cutover.md](cutover.md).

- The campaign publishes into the wallet's bucket
  (`packages/launch-campaign-web/scripts/publish-frontend.ts`): the `launch/` subtree of the
  canonical wallet, or of `previews/wallet-pr-<n>/` for a preview, under the wallet tier's deploy
  role, invalidating the wallet distribution's `/launch` paths. The wallet's publish never touches
  `launch/`.
- The wallet distribution's KVS needs `campaign-origin-secret` (the campaign API's
  `CAMPAIGN_ORIGIN_SECRET`; the prod-backed preview host's KVS holds the preview secret under
  `origin-secret`), [deploy runbook §3.3](../deploy-runbook.md#33-bring-up-per-tier-one-time). The
  campaign API secret's `BETTER_AUTH_URL` is the wallet origin and its `TRUSTED_ORIGINS` name the
  wallet preview hosts.
- A campaign preview is the `launch/` subtree of its wallet preview's prefix: `preview-full` builds
  both; `preview-campaign` alone publishes the campaign under a wallet preview host that may hold
  no wallet; the wallet's daily cleanup removes both.
- Old hosts are redirects and stay until the campaign front-end distribution, its bucket and
  certificate are decommissioned; the API, RDS, SQS, the OG CDN, the invite host and the WAF stay.
