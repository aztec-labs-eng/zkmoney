---
title: Delivery
---

# Delivery

How code gets from a pull request to running in AWS: the checks, the deploy pipelines per tier, the release, PR previews, and the identity each job runs as. Workflow files are in [`.github/workflows/`](../../.github/workflows).

## At a glance

| Tier | What deploys it | Gate |
| --- | --- | --- |
| staging | A merge to `next` deploys infra, the wallet and the campaign automatically. Backend images and contracts deploy on dispatch. | `staging` GitHub environment branch policy |
| dev | A push to `feat/campaign-into-wallet-r1` runs `CD — Integration Dev` (see below). Otherwise dispatch `Deploy zkMoney` or `Deploy Launch Campaign (AWS)` from a branch | `dev` environment branch policy |
| prod | A `v<semver>` tag created by `Release Prod` | `release-production` reviewers; `production` environment |

```mermaid
flowchart LR
  pr["Pull request"] --> ci["CI checks<br/>ci.yml"]
  ci --> merge["Merge to next"]
  merge --> stg["Staging CD<br/>infra, wallet, campaign"]
  merge -.->|"dispatch"| stgfull["Deploy zkMoney<br/>target staging"]
  branch["Feature branch"] -.->|"dispatch"| dev["Deploy zkMoney<br/>target dev"]
  merge --> rel["Release Prod<br/>dispatch on next"]
  rel -->|"creates v tag"| tag["Deploy Production Release"]
  tag --> prodapp["Deploy zkMoney<br/>target prod"]
  tag --> prodcamp["Deploy Launch Campaign<br/>target prod"]
```

`deploy-integration-dev.yml` calls `Deploy zkMoney` with `target=dev`, publishes the wallet, and rolls the backend only when `packages/backend/**` or `packages/core/**` changed since that workflow's last successful run. The comparison starts at the last successful run, not at the previous push, because the tier mutex keeps one pending run and cancels the older one, which can hold the only backend change. While that branch owns dev, a dispatch from another branch can leave dev out of step with it until the next backend change. Delete the workflow when round 1 merges into `next`.

## Pull request checks

`ci.yml` runs a planner (`scripts/ci-plan.mjs`) that picks the suites a change needs from the pnpm package graph. The required check is `ci / gate`.

For infrastructure, `ci-infra.yml` adds:

| Job | Runs when | Does | Credentials |
| --- | --- | --- | --- |
| `check` | Any `iac/**` change | `terraform fmt -check -recursive iac/`, then `init -backend=false` and `validate` on all five roots | none |
| `plan-staging-app` | Same | `deployctl infra plan --target staging --pr <n>`; posts the plan as a PR comment | `github-actions-plan-staging` (read-only) |
| `plan-staging-campaign` | Same | Same for `iac/launch-campaign` | `launch-campaign-ci-plan-staging` (read-only) |

Prod is never planned on a pull request. Its only PR coverage is `check` plus the staging plan, which runs the same code.

## Staging on merge

| Workflow | Name | Triggers on `next` when these change | Does |
| --- | --- | --- | --- |
| `deploy-infra.yml` | CD — App Tier IAC | `iac/zkmoney-app/**`, `iac/modules/**` | Terraform apply of `zkmoney-app` as staging |
| `deploy-web-wallet.yml` | CD — Web Wallet | Wallet source and its packages | Build the wallet, publish to `wallet.staging.zk.money`, roll the svc proxy Lambda code |
| `deploy-launch-campaign.yml` | CD — Launch Campaign | Campaign source, `iac/launch-campaign/**`, `iac/modules/**` | Campaign infra apply, Lambda code, migrations, front end |

Backend images and contracts do not deploy on merge. Dispatch `Deploy zkMoney` (all layers) or `CD — Backend APIs` (images only, from `next`).

## Deploy zkMoney

`deploy-new-version.yml` deploys one tier end to end from one commit, under one identity. Dispatch it for dev or staging; the release tag calls it for prod.

```mermaid
flowchart LR
  guard["guard"] --> prepare["prepare<br/>gates, terraform apply"]
  guard --> toolchain["toolchain<br/>compile Noir contracts"]
  prepare & toolchain --> images["build-images<br/>docker build, push to ECR"]
  prepare & toolchain --> contracts["contracts<br/>deploy L2 contracts"]
  prepare & toolchain --> web["build-web<br/>build wallet bundle"]
  images & contracts & web --> profile["publish-profile<br/>write new profile version"]
  profile --> roll["roll<br/>new task defs, migrations, ECS update"]
  images & contracts & web --> pubweb["publish-web<br/>upload bundle, invalidate"]
  roll & pubweb --> finalize["finalize<br/>point current.json at the new version"]
```

| Input | Default | Effect |
| --- | --- | --- |
| `target` | | `dev` or `staging` on dispatch; `prod` only from the tag |
| `infra`, `contracts`, `backend`, `web_wallet` | all `true` | Pick the layers. A new profile version is published only when both `infra` and `contracts` run |
| `bootstrap_generation` | `false` | First deploy of a new profile generation (new tier, or a `MANIFEST_AZTEC_VERSION` bump) |
| `bootstrap_infra` | `false` | Dev only: create ECS task families before any image exists |

Gates in `prepare` stop the run before anything changes: environment preflight, `iac/scripts/validate-secrets.sh` (every required SSM value is set), and the Oxide manifest check.

`current.json` moves last, and only after the roll succeeds. A failed run leaves the live profile where it was.

## Backend roll

How a new image replaces a running service (`.github/scripts/backend-roll.sh` and `ecs-roll.sh`).

```mermaid
sequenceDiagram
  participant CI as CI job
  participant ECR as ECR obsidion-env
  participant ECS as ECS
  participant M as Migration task
  participant DB as RDS

  CI->>ECR: Check every service-sha tag exists
  CI->>ECS: Describe the task family Terraform registered
  CI->>ECS: Register a revision with the new image and profile version
  Note over CI: Skip if identical to what the service already runs
  CI->>M: Run migrate.ts as a one-off Fargate task, if migrations changed
  M->>DB: Apply migrations
  M-->>CI: Exit 0, or fail the deploy with the old revision still serving
  CI->>ECS: update-service to the new revision
  CI->>ECS: wait services-stable
  CI->>ECS: Confirm the service runs the new revision
```

- Image tags are `<service>-<full 40-char git sha>`. The repo is immutable, so a tag is never overwritten.
- A failed deploy rolls back by itself: every ECS service has a deployment circuit breaker.
- `oidc-jwk-cron` is a scheduled task. The roll registers its new revision and the next hourly run picks it up.
- Terraform reads the running image back (`*_track_deployed_image = true`), so a later apply does not revert a roll.

## Production release

1. Dispatch **Release Prod** (`release-prod.yml`) from `next` with a `version` (and optionally a `commit` on `next`).
2. The `validate` job checks the version and commit. The `release` job waits for a `release-production` reviewer, then pushes an annotated `v<version>` tag. No branch moves.
3. The tag starts **Deploy Production Release** (`deploy-prod-release.yml`), which runs two jobs in parallel:
   - `Deploy zkMoney` with `target: prod`, all layers.
   - `Deploy Launch Campaign (AWS)` with `target: prod`, all layers.

`Release Staging` creates an `rc-<version>` marker tag on `next`. Nothing deploys from it.

## Launch campaign

`deploy-new-campaign.yml` (Deploy Launch Campaign (AWS)) runs three layers in order. Each is a reusable workflow.

| Layer | Workflow | Does |
| --- | --- | --- |
| infra | `campaign-infra.yml` | Build the three Lambda zips, then Terraform apply `iac/launch-campaign` |
| backend | `campaign-backend.yml` | Update the API, authorizer, push worker and facts Lambda code; run migrations through a Lambda invoke |
| frontend | `campaign-frontend.yml` | Build with the environment's `VITE_*` values, check the bundle, publish to S3, invalidate |

Inputs: `target` (dev or staging on dispatch), `infra`, `backend`, `frontend`, `dry_run`. Dev infra applies only after `DEV_CAMPAIGN_CUTOVER_COMPLETE=true` is set in the `launch-campaign-dev` environment.

## PR previews

A label on a PR publishes a preview. The build runs the PR's code with no AWS credentials; a separate trusted workflow from `next` publishes the result.

```mermaid
sequenceDiagram
  participant PR as Labeled PR
  participant B as CI build, PR code
  participant G as Deploy preview, next code
  participant S3 as Preview bucket
  participant C as PR comment

  PR->>B: pull_request event
  B->>B: Build the bundle with no AWS credentials
  B-->>G: workflow_run with the built artifact
  G->>G: Check labels, fork, staleness
  G->>S3: Publish to previews/label-pr-n
  G->>C: Post the preview URL
```

| Label | Backend | Host |
| --- | --- | --- |
| `preview-wallet` | staging | `wallet-pr-<n>.staging.zk.money` |
| `preview-campaign` | staging | `pr-<n>.launch.staging.zk.money` |
| `preview-full` | staging | Both of the above, wired to each other |
| `preview-prod` | prod | `wallet-pr-<n>.preview.zk.money` and `launch-pr-<n>.preview.zk.money`, hosted in the staging account |
| `preview-keep` | | Stops the nightly cleanup from deleting the preview |

`cleanup-previews.yml` runs nightly and deletes previews with no upload for three days. Buckets also expire previews after 14 days. Detail: [Web wallet hosting](../../iac/docs/web-wallet-hosting.md#pr-previews).

## Identities

CI uses GitHub OIDC to assume AWS roles. No long-lived AWS keys are stored in GitHub.

| Role | Account | Can do | Trusted for | Wired as |
| --- | --- | --- | --- | --- |
| `github-actions-admin-dev` | dev | Administrator | `environment:dev`, `environment:launch-campaign-dev` | secret `AWS_DEPLOY_ROLE_DEV`; var `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-dev` |
| `github-actions-admin-staging` | staging | Administrator | `environment:staging`, `environment:launch-campaign-staging` | secret `AWS_DEPLOY_ROLE_STAGING`; var `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-staging` |
| `github-actions-admin-prod` | prod | Administrator | `environment:production`, `environment:launch-campaign-production` | secret `AWS_DEPLOY_ROLE_PROD`; var `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-production` |
| `github-actions-plan-staging` | staging | Read-only, for the app plan | `pull_request` | repo secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN` |
| `launch-campaign-ci-plan-staging` | staging | Read-only, for the campaign plan | `pull_request` | repo secret `AWS_LAUNCH_CAMPAIGN_PLAN_ROLE_STAGING` |
| `launch-campaign-ci-deploy-staging` | staging | Publish campaign previews only | `environment:launch-campaign-staging` | var `AWS_PREVIEW_ROLE_ARN` in `launch-campaign-staging` |
| `github-actions-web-wallet-prod-preview-staging` | staging | Publish prod-backed previews only (`previews/*`, `campaign/previews/*`) | `environment:web-wallet-preview-prod` | var `AWS_PREVIEW_ROLE_ARN` in `web-wallet-preview-prod` |

Rules that keep this safe:

- A pull request can assume only the two read-only plan roles.
- The admin roles are defined in `iac/accounts/*`, which CI never applies, so no job can change its own permissions.
- Preview builds run without credentials. The publish job runs the `next` copy of the workflow.
- Campaign previews and prod-backed previews publish with narrow roles. Staging wallet previews publish with the staging admin role (`AWS_DEPLOY_ROLE_STAGING`), so their safety rests on the build and publish split alone.

## Manual workflows

| Workflow | Inputs | Use it to |
| --- | --- | --- |
| Deploy zkMoney | `target`, layer toggles, `bootstrap_*` | Deploy dev or staging end to end |
| CD — Backend APIs | `services`, `build_only` | Build and roll staging backend images from `next` |
| CD — App Tier IAC | `staging_app`, `plan_only` | Re-run or preview the staging app apply |
| CD — Web Wallet | none | Republish the staging wallet |
| Deploy Launch Campaign (AWS) | `target`, layer toggles, `dry_run` | Deploy the campaign to dev or staging |
| Release Prod | `version`, `commit` | Cut a production release |
| Add OIDC aud (staging) | `aud` | Register a new OAuth client id on the staging `OidcKeyRegistry` |
| Cleanup Expired Previews | none | Run the preview sweep now |

## Known gaps

- No workflow checks `/health` after a deploy. Check by hand: [Operations](../../iac/docs/operations.md#check-a-tier-is-healthy).
- `CD — App Tier IAC` and a dispatched `Deploy zkMoney` for staging can both apply `iac/zkmoney-app` at once. The second waits two minutes on the state lock, then fails. Re-run it.
- A change to only the svc proxy Lambda code (`iac/modules/app-tier/modules/web-wallet/lambda/**`) does not trigger `CD — Web Wallet`; it ships with the next wallet publish.
