# Browser passkey relying parties

The deployment environment selects the browser passkey RP. Changing the wallet's network or RPC endpoints does not change it. `@obsidion/core/constants` defines the IDs; `@obsidion/passkey-web` applies the policy to the wallet and the campaign, which share one origin (the campaign is `/launch` on the wallet host; `docs/campaign/same-origin.md`).

| `VITE_PASSKEY_ENVIRONMENT` | RP ID              | Page origin                                                                       |
| -------------------------- | ------------------ | --------------------------------------------------------------------------------- |
| `production`               | `auth.zk.money`    | `https://wallet.zk.money` (the campaign at `/launch`)                              |
| `staging`                  | `staging.zk.money` | `https://wallet.staging.zk.money`                                                  |
| `preview`                  | `staging.zk.money` | `https://wallet-pr-123.staging.zk.money`                                           |
| `prod-preview`             | `preview.zk.money` | `https://wallet-pr-123.preview.zk.money`; the campaign keeps the production site origin `https://wallet.zk.money` for sign-in |
| `local` (default)          | `localhost`        | Local browser and desktop development, including different ports                  |

Hosted workflows set `VITE_PASSKEY_ENVIRONMENT` directly. They no longer consume the redundant `WEB_WALLET_PASSKEY_RP_ID`, campaign `VITE_PASSKEY_RP_ID`, or `LAUNCH_CAMPAIGN_PREVIEW_PASSKEY_RP_ID` GitHub variables. Existing repository, staging and Preview settings can remain; they do not select the RP. A manually supplied `VITE_PASSKEY_RP_ID` must match the selected environment or the build fails. Both front ends emit `passkey-target.json`, checked by `scripts/passkeys/assert-target.mjs` before publication. Production deploy/release workflows also use its `--live` check to require the approved related-origins document before publishing. A build that names a wallet or campaign on another origin (the desktop launcher's hosted campaign) must keep it under its own RP; a path names the build's own origin and needs no check.

Production uses [WebAuthn related origins](https://www.w3.org/TR/webauthn-3/#sctn-related-origins). `https://auth.zk.money/.well-known/webauthn` must respond with HTTP 200 and `Content-Type: application/json`, without a redirect or authentication challenge. Its `origins` array contains exactly `https://auth.zk.money`, `https://recovery.zk.money`, `https://wallet.zk.money` and `https://launch.zk.money` (the campaign's old host, now a redirect; it leaves the list with the campaign front end's decommission). A browser that rejects the related-origin request gets a clear passkey error; the application does not retry against another RP.

Staging and previews use the normal domain-suffix rule. They need no related-origin entries, wildcards in the production document, or per-preview origin registration. A production passkey and a staging passkey are separate credentials.

## Desktop

`DESKTOP_PAGE_HOSTNAME` controls the local HTTPS page hostname. `VITE_PASSKEY_ENVIRONMENT` controls the bundle's RP. Production uses `wallet.zk.money` and `auth.zk.money`, respectively; staging uses `wallet.staging.zk.money` and `staging.zk.money`; local development uses `localhost` for both. Chrome maps only the page hostname to loopback, so the production related-origins document remains a public HTTPS request to `auth.zk.money`.

`build-web.sh` validates the pair and records `pageHostname` and `passkeyRpId` in `build-meta.json`. `compose-config.js` reads the committed launcher defaults and writes `config/generated.json` for local runs and installers. Hosted builds leave the sandbox proxy defaults available for later local builds. Startup rejects a launcher hostname or RP that differs from the bundle metadata, including metadata outside `app.asar`. Runtime endpoint settings do not change either identity. Hosted desktop builds proxy `/svc/predicate` to the matching public wallet CDN; Node resolves that upstream normally, outside Chrome's loopback mapping.

Release tags without a prerelease suffix use the GitHub `production` environment. Prerelease tags use `staging`. Manual runs select `prod` or `staging` explicitly. The committed development configuration remains local.

## Disposable state

Before mounting account consumers, the wallet removes incompatible RP identity records, active pointers, cached keys, wallet identity and handoff material. Compatible records remain usable. An account cannot restore from an old RP's cache or force an assertion against that credential. No credential migration or legacy RP recovery is supported.

Campaign hints, reservations, session markers and the hand-off material carry the RP. An absent or mismatched session marker returns to sign-in without restoring an old server session; hand-off material for another RP is removed unread. The hand-off's passkey is the wallet's RP by construction, since both apps share the origin. A new sign-in establishes a fresh session.

## Validation

Run the affected package builds with `pnpm build`. Focused suites cover shared RP selection and refusals, wallet creation/recovery/signing and cache restoration, campaign sessions and handoffs, and desktop configuration.

```sh
pnpm --filter @obsidion/passkey-web build
pnpm --filter @obsidion/passkey-web test
pnpm --filter @obsidion/web-wallet test -- env profileBootConfig webAlphaAuthService webPasskeyIdentityMap activeStorage handoffMaterial discardIncompatiblePasskeyState onboardingPendingStep
pnpm --filter @obsidion/launch-campaign-web test -- campaignAccount campaignSession walletHandoff handoff
pnpm --dir packages/web-wallet-desktop build
pnpm --dir packages/web-wallet-desktop test
pnpm --filter @obsidion/web-wallet test:passkey-rp-browser
```

The browser check requires OpenSSL and Playwright Chromium (`pnpm --dir packages/web-wallet exec playwright install chromium`). It serves the proposed related-origins document over local HTTPS under the deployment hostnames, uses a virtual authenticator, checks RP hashes and signatures, compares the campaign page's and the wallet's PRF output on one origin, and exercises staging/preview sharing and refusal of an unapproved related origin. It does not verify the live deployment or a physical passkey provider.

## Deployment order

1. Publish `packages/auth-web` first. Verify the live well-known response has HTTP 200, JSON content type and exactly the four approved origins. Do not change the wallet/campaign production deployment before this check passes.
2. Merge and deploy the coordinated wallet and campaign build policy. The wallet bakes `VITE_CAMPAIGN_URL=/launch`; the production campaign must use `VITE_SITE_ORIGIN=https://wallet.zk.money` (its API's `BETTER_AUTH_URL` is the same origin). Check each deployed `passkey-target.json`. Obsolete production RP variables can be removed after the old workflows are no longer used; preserve staging and Preview settings.
3. Build the production desktop release with the independent page hostname and RP, then verify its metadata before publishing the draft release.
4. With a physical passkey provider, create a credential on the production campaign, hand off to the wallet, sign a transaction and recover in a fresh browser profile. Repeat on staging and a paired preview. Confirm neither environment offers the other environment's credential. Repeat signing from the production desktop launcher, and check the unsupported-browser error without an RP fallback.

The code and automated browser checks can be reviewed before these publication steps. Mobile/native configuration, account migration and preview-origin automation are outside this change.
