---
title: Cutting the campaign over to the wallet's origin
---

# Cutting the campaign over to the wallet's origin

The runbook for PR #1970 ([same-origin.md](same-origin.md) has the design). It moves the campaign
from `launch.<zone>` to `<wallet host>/launch`, staging first, then production, then retires the
old front end. Two facts shape the order:

- **The wallet host must serve `/launch` before anything points at it.** The redirects, the
  wallet's own bounce and the invite host all land there. `iac/zkmoney-app` (the wallet
  distributions) is applied from a workstation and never by a merge, so it goes first, by hand.
- **Sign-in has one domain.** The API's SIWE plugin accepts only the host of `BETTER_AUTH_URL`.
  The moment that secret moves to the wallet origin, sign-in on the old host stops and starts on
  `/launch`; the redirects must follow within minutes, so the flip and the merge (or the tag) are
  done back to back.

Passkeys, invite cookies and the campaign API are untouched: the relying party stays
`staging.zk.money` / `auth.zk.money`, `INVITE_COOKIE_DOMAIN` already spans both hosts, and the API
keeps its own host and stamp. No DNS changes anywhere.

## What fires on a merge to `next`

| Workflow | Trigger | Effect on staging |
| --- | --- | --- |
| `deploy-launch-campaign-infra.yml` | `iac/launch-campaign/**`, `iac/modules/**` | applies `iac/launch-campaign`: the old site and preview hosts answer 301 to `/launch` on the wallet host, the invite host lands there |
| `deploy-launch-campaign.yml` | `packages/launch-campaign-web/**` and its deps | deploys the API, worker and authorizer, migrates, then builds the bundle in `launch-campaign-staging` and publishes it into the wallet bucket's `launch/` under the `staging` environment's `AWS_DEPLOY_ROLE_STAGING` |
| `deploy-web-wallet.yml` | `packages/web-wallet/**` and its deps | publishes the wallet built with `VITE_CAMPAIGN_URL=/launch` |
| (nothing) | `iac/zkmoney-app/**`, `iac/modules/app-tier/**` | the wallet distributions change only when applied by hand |

The three run in parallel, so without the preparation below the redirect can land minutes before
the bundle. A production tag (`deploy-prod-release.yml`) applies both roots and publishes both apps
the same way, also in parallel.

## Staging

From the branch, with staging credentials and Terraform 1.10 or later. `user:pass` is the wallet
host's basic-auth credential.

```shell
git checkout ja/campaign-on-wallet-origin
export AWS_PROFILE=obsidion_staging
```

**1. The wallet distributions gain `/launch`.** Additive: the old hosts keep serving. Expect the
canonical and previews distributions and the prod-backed preview host updated, one new
response-headers policy, the WAF rate rule and body-size override on both wallet ACLs, and the
prod-preview publish role narrowed to `previews/*`. The PR's `plan-staging` job shows the same.

```shell
./iac/scripts/tf.sh staging zkmoney-app plan
./iac/scripts/tf.sh staging zkmoney-app apply
```

**2. The stamp the `/launch/api/*` behaviors add.** The same value as the API secret's
`CAMPAIGN_ORIGIN_SECRET`; nothing rotates, so no authorizer cache reset. The prod-backed preview
host's KVS already holds the preview stamp under `origin-secret` and is not touched.

```shell
KVS_ARN="$(./iac/scripts/tf.sh staging zkmoney-app output -raw web_wallet_auth_kvs_arn)"
STAMP="$(aws secretsmanager get-secret-value --region us-east-1 --secret-id launch-campaign-api-staging \
  --query SecretString --output text | jq -r .CAMPAIGN_ORIGIN_SECRET)"
ETAG="$(aws cloudfront-keyvaluestore describe-key-value-store --region us-east-1 --kvs-arn "$KVS_ARN" \
  --query ETag --output text)"
aws cloudfront-keyvaluestore put-key --region us-east-1 --kvs-arn "$KVS_ARN" --if-match "$ETAG" \
  --key campaign-origin-secret --value "$STAMP"
unset STAMP
curl -sS -o /dev/null -w '%{http_code}\n' -u user:pass https://wallet.staging.zk.money/launch/api/auth/get-session
# 200: the origin, the stamp and the prefix strip all work, with no bundle published yet.
```

**3. Build inputs.** The campaign's site origin is the wallet's; the wallet URL variables are
retired (a leftover `VITE_WALLET_URL` only makes the hand-off links absolute, to the same origin).

```shell
gh variable set VITE_SITE_ORIGIN --env launch-campaign-staging --body https://wallet.staging.zk.money
gh variable delete VITE_WALLET_URL --env launch-campaign-staging
gh variable set LAUNCH_CAMPAIGN_PREVIEW_SITE_ORIGIN --env Preview --body https://wallet.staging.zk.money
gh variable delete LAUNCH_CAMPAIGN_PREVIEW_WALLET_URL --env Preview
gh variable delete LAUNCH_CAMPAIGN_PREVIEW_HOST_ZONE --env Preview
gh variable delete WEB_WALLET_CAMPAIGN_URL --env staging
```

From here until the merge, a push to `next` that builds the campaign would bake the wallet origin
into the old host's bundle and break its sign-in. Do not merge anything else in between.

**4. The campaign under `/launch`, before anything points there.** The publisher reads the wallet
tier's SSM facts and refuses a bundle built for another origin, which is why step 3 comes first.

```shell
(cd packages/launch-campaign-web && pnpm build:frontend staging && pnpm publish:frontend staging)
curl -sI -u user:pass https://wallet.staging.zk.money/launch | grep -i 'HTTP/\|content-security-policy\|x-frame-options'
# 200; a policy starting default-src 'self'; x-frame-options: DENY. No cross-origin-opener-policy.
curl -sI https://wallet.staging.zk.money/launch/og.png | head -1     # 200 without credentials
```

Open `https://wallet.staging.zk.money/launch/` in a browser: the landing renders. Sign-in does not
work yet (the domain moves next).

**5. Sign-in moves.** In `.env.secrets.staging`: `BETTER_AUTH_URL=https://wallet.staging.zk.money`
and `TRUSTED_ORIGINS=https://wallet-pr-*.staging.zk.money,https://*.launch.staging.zk.money` (the
old pattern goes in step 8). The push recycles the readers; from this moment the old host cannot
sign in, and `/launch` can.

```shell
(cd packages/launch-campaign-web && pnpm secrets:push staging)
```

**6. Merge PR #1970**, right away. Watch the three workflows to green; the campaign CD republishes
the bundle of step 4, which is harmless.

**7. Checks.**

```shell
H=https://wallet.staging.zk.money
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://launch.staging.zk.money/?ref=k7mv2xq'
# 301 https://wallet.staging.zk.money/launch/?ref=k7mv2xq
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://pr-1.launch.staging.zk.money/x
# 301 https://wallet-pr-1.staging.zk.money/launch/x
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://invite.staging.zk.money/
# 302 https://wallet.staging.zk.money/launch/
curl -sI -u user:pass "$H/" | grep -i cross-origin-opener-policy          # the wallet keeps its isolation
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$H/launch/api/admission/verify"   # not 401: the desktop wallet's route is public
```

In a browser with no wallet: `https://wallet.staging.zk.money/` lands on the campaign; sign in with
a wallet; reserve a name; open the wallet from the reserved-tag screen on a laptop and on an
iPhone. Both enter without a second passkey prompt, then reach the deposit step. An invite link
(`invite.staging.zk.money/<code>`) shows its card and lands on `/launch/?invite=<code>`. The next
PR labelled `preview-full` publishes to `wallet-pr-<n>.staging.zk.money/launch`.

**8. Tidy.** Drop `https://*.launch.staging.zk.money` from `TRUSTED_ORIGINS` and push the secrets
again. `launch-campaign-staging`'s `AWS_PREVIEW_ROLE_ARN` is no longer read and can go.

## Production

The same order, by hand up to the tag; the tag then applies both roots (no-ops after steps 1 and
4), deploys the campaign backend and publishes both apps. Prod's campaign root and secret live in
`us-east-1`; the wallet tier in `eu-west-2`.

```shell
export AWS_PROFILE=obsidion_prod
# 1
./iac/scripts/tf.sh prod zkmoney-app plan && ./iac/scripts/tf.sh prod zkmoney-app apply
# 2
KVS_ARN="$(./iac/scripts/tf.sh prod zkmoney-app output -raw web_wallet_auth_kvs_arn)"
STAMP="$(aws secretsmanager get-secret-value --region us-east-1 --secret-id launch-campaign-api-prod \
  --query SecretString --output text | jq -r .CAMPAIGN_ORIGIN_SECRET)"
ETAG="$(aws cloudfront-keyvaluestore describe-key-value-store --region us-east-1 --kvs-arn "$KVS_ARN" \
  --query ETag --output text)"
aws cloudfront-keyvaluestore put-key --region us-east-1 --kvs-arn "$KVS_ARN" --if-match "$ETAG" \
  --key campaign-origin-secret --value "$STAMP"
unset STAMP
curl -sS -o /dev/null -w '%{http_code}\n' -u user:pass https://wallet.zk.money/launch/api/auth/get-session   # 200
# 3
gh variable set VITE_SITE_ORIGIN --env launch-campaign-production --body https://wallet.zk.money
gh variable delete VITE_WALLET_URL --env launch-campaign-production
gh variable set LAUNCH_CAMPAIGN_PREVIEW_SITE_ORIGIN --env preview-prod --body https://wallet.zk.money
gh variable delete LAUNCH_CAMPAIGN_PREVIEW_WALLET_URL --env preview-prod
gh variable delete LAUNCH_CAMPAIGN_PREVIEW_HOST_ZONE --env preview-prod
gh variable delete WEB_WALLET_CAMPAIGN_URL --env production
# 4
(cd packages/launch-campaign-web && pnpm build:frontend prod && pnpm publish:frontend prod)
# 5: .env.secrets.prod: BETTER_AUTH_URL=https://wallet.zk.money; TRUSTED_ORIGINS keeps
#    https://*.preview.zk.money (it already covers wallet-pr-*.preview.zk.money).
(cd packages/launch-campaign-web && pnpm secrets:push prod)
# 6: cut the release tag, right away. It turns the old hosts into redirects, deploys the API and
#    the authorizer (its preview stamp now binds to wallet-pr-<n>.preview.zk.money), and publishes
#    the wallet with /launch.
# 7: the staging checks with the prod names; the prod-backed preview PR (preview-prod) for the
#    hand-off with real accounts.
```

Until the tag's wallet publish lands, the live wallet's bounce still targets
`https://launch.zk.money`, which now redirects: one extra hop, nothing broken. A campaign hand-off
to that older wallet works too, with the passkey prompt the bridge used to save; the new wallet
removes it.

## Rollback

- **Before the merge (staging steps 1 to 5):** nothing user-visible changed except sign-in. Put
  `BETTER_AUTH_URL` back and push the secrets. The `/launch` prefix and the KVS key are inert.
- **After the merge:** revert the merge commit on `next`. The workflows restore the old hosts
  (`iac/launch-campaign` serves the bucket again, which still holds the last bundle), republish the
  old campaign bundle there and the wallet with the absolute campaign URL. Then put the secret and
  the variables back. The `iac/zkmoney-app` change can stay: `/launch` on the wallet host is only
  reached by what this PR ships.
- **Production:** the reverse of the tag: reapply `iac/launch-campaign` from the previous release
  (the old bucket is intact), put the secret and variables back, and republish the previous
  campaign and wallet bundles. S3 versioning holds every previous `index.html`.

## What users notice

- Sessions do not carry over: the session cookie now lives on the wallet host under `/launch`, so
  everyone signs in again once. Old-host sessions expire on their own.
- Push subscriptions are per origin. Existing ones keep delivering (the endpoint is the browser's
  push service), and a click opens the old origin, which redirects; new subscriptions are made on
  `/launch`.
- Old hand-off links and share links in the wild redirect to the same path under `/launch`;
  `?ref=` and `?invite=` survive. Passkeys made on the old host work unchanged.
- The wallet host's basic auth now covers the campaign: one credential for both, and the old
  campaign KVS keys only matter to the invite host.

## Retiring the old front end

After the redirects have done their work (give share links in the wild a few weeks), a follow-up
PR removes from `iac/launch-campaign` the site bucket, the site and preview distributions with
their certificates and viewer functions, `web_domain` / `web_vercel_target`, `site_aliases` /
`site_certificate_arn`, the `launch-campaign-ci-deploy-<env>` role and the `frontend/*` facts. The
API, RDS, SQS, the OG CDN, the invite host and the WAF stay. Decide then whether `launch.<zone>`
keeps redirecting (keep the distribution, drop the bucket) or goes dark. In the same window,
`WEB_PASSKEY_PRODUCTION_ORIGINS` (`packages/core`) drops `https://launch.zk.money` and the
related-origins document is republished.
