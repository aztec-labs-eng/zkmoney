# Browser passkey relying parties

The deployment environment selects the browser passkey RP. Changing the wallet's network or RPC endpoints does not change it. `@obsidion/core/constants` defines the IDs; `@obsidion/passkey-web` applies the policy to the wallet, campaign and separately built handoff bridge.

| `VITE_PASSKEY_ENVIRONMENT` | RP ID              | Page origins                                                                       |
| -------------------------- | ------------------ | ---------------------------------------------------------------------------------- |
| `production`               | `zk.money`         | `https://wallet.zk.money`, `https://launch.zk.money`                               |
| `staging`                  | `staging.zk.money` | `https://wallet.staging.zk.money`, `https://launch.staging.zk.money`               |
| `preview`                  | `staging.zk.money` | `https://wallet-pr-123.staging.zk.money`, `https://pr-123.launch.staging.zk.money` |
| `local` (default)          | `localhost`        | Local browser and desktop development, including different ports                   |

Hosted workflows set `VITE_PASSKEY_ENVIRONMENT` directly. They no longer consume the redundant `WEB_WALLET_PASSKEY_RP_ID`, campaign `VITE_PASSKEY_RP_ID`, or `LAUNCH_CAMPAIGN_PREVIEW_PASSKEY_RP_ID` GitHub variables. Existing repository, staging and Preview settings can remain; they do not select the RP. A manually supplied `VITE_PASSKEY_RP_ID` must match the selected environment or the build fails. Both front ends emit `passkey-target.json`, checked by `scripts/passkeys/assert-target.mjs` before publication. The wallet and campaign publish scripts repeat this check for operator-driven deployments, including previews. The checker pins its expected RPs independently of the application constants and explicitly rejects `zk.money` for every non-production deployment. The `passkey-production-build-guard` CI job exercises the emitted metadata and rejects mislabeled artifacts and stale RP values. The build also rejects handoff origins from another environment.

Production uses the normal [WebAuthn domain-suffix rule](https://www.w3.org/TR/webauthn-3/#relying-party-identifier). The root domain and its HTTPS subdomains can use `zk.money` credentials without a `/.well-known/webauthn` document. The wallet and campaign do not depend on the auth site's deployment. The existing auth/recovery document remains for their `auth.zk.money` credentials.

Staging and previews use `staging.zk.money` through the same suffix rule. The configured RPs select separate production and staging credentials. This is build configuration separation: browsers also permit a staging or preview subdomain to request `zk.money` explicitly. CI prevents our non-production builds from selecting that RP; it does not restrict the browser's domain-suffix rule. `WEB_PASSKEY_PRODUCTION_ORIGINS` checks the configured build/handoff URLs, not browser authorization.

## Desktop

`DESKTOP_PAGE_HOSTNAME` controls the local HTTPS page hostname. `VITE_PASSKEY_ENVIRONMENT` controls the bundle's RP. Production uses `wallet.zk.money` and `zk.money`, respectively; staging uses `wallet.staging.zk.money` and `staging.zk.money`; local development uses `localhost` for both. Chrome maps the page hostname to loopback. The page uses the parent-domain RP without fetching a related-origins document.

`build-web.sh` validates the pair and records `pageHostname` and `passkeyRpId` in `build-meta.json`. `compose-config.js` reads the committed launcher defaults and writes `config/generated.json` for local runs and installers. Hosted builds leave the sandbox proxy defaults available for later local builds. Startup rejects a launcher hostname or RP that differs from the bundle metadata, including metadata outside `app.asar`. Runtime endpoint settings do not change either identity. Hosted desktop builds proxy `/svc/predicate` to the matching public wallet CDN; Node resolves that upstream normally, outside Chrome's loopback mapping.

Release tags without a prerelease suffix use the GitHub `production` environment. Prerelease tags use `staging`. Manual runs select `prod` or `staging` explicitly. The committed development configuration remains local.

## Disposable state

Before mounting account consumers, the wallet removes incompatible RP identity records, active pointers, cached keys, wallet identity and handoff material. Compatible records remain usable. An account cannot restore from an old RP's cache or force an assertion against that credential. No credential migration or legacy RP recovery is supported.

Campaign hints, reservations and session markers carry the RP. An absent or mismatched session marker returns to sign-in without restoring an old server session. New handoff URLs include `rp`; the wallet ignores credential hints and the passkey-entry shortcut when that RP is absent or mismatched. A new sign-in establishes a fresh session.

## Validation

Run the affected package builds with `pnpm build`. Focused suites cover shared RP selection and refusals, wallet creation/recovery/signing and cache restoration, campaign sessions and handoffs, and desktop configuration.

```sh
pnpm --filter @obsidion/passkey-web build
pnpm --filter @obsidion/passkey-web test
node --test scripts/passkeys/*.test.mjs
pnpm --filter @obsidion/web-wallet test -- env profileBootConfig webAlphaAuthService webPasskeyIdentityMap activeStorage handoffMaterial discardIncompatiblePasskeyState onboardingPendingStep
pnpm --filter @obsidion/launch-campaign-web test -- campaignAccount campaignSession walletBridge handoff
pnpm --dir packages/web-wallet-desktop build
pnpm --dir packages/web-wallet-desktop test
pnpm --filter @obsidion/web-wallet test:passkey-rp-browser
```

The browser check requires OpenSSL and Playwright Chromium (`pnpm --dir packages/web-wallet exec playwright install chromium`). It serves local HTTPS under the deployment hostnames with no related-origins document, uses a virtual authenticator, checks RP hashes and signatures, compares production root/subdomain PRF output, tests the actual built production/staging/preview bridge pages, and exercises staging/preview sharing and refusal of a different registrable domain. It asserts that valid ceremonies make no related-origin requests. It does not verify the live deployment or a physical passkey provider.

## Deployment order

1. Merge and deploy the coordinated wallet and campaign build policy. The production wallet must use `WEB_WALLET_CAMPAIGN_URL=https://launch.zk.money`; the production campaign must use `VITE_WALLET_URL=https://wallet.zk.money` and `VITE_SITE_ORIGIN=https://launch.zk.money`. Check each deployed `passkey-target.json`: production uses `zk.money`, staging/previews use `staging.zk.money`. Obsolete production RP variables can be removed after the old workflows are no longer used; preserve staging and Preview settings.
2. Build the production desktop release with page hostname `wallet.zk.money` and RP `zk.money`, then verify its metadata before publishing the draft release.
3. With a physical passkey provider, create a credential on the production campaign, hand off to the wallet, sign a transaction and recover in a fresh browser profile. Repeat on staging and a paired preview. Confirm the configured environments select their respective credentials. Repeat signing from the production desktop launcher.

The code and automated browser checks can be reviewed before these publication steps. Mobile/native configuration, account migration and preview-origin automation are outside this change.
