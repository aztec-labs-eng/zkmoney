---
title: Delivery
---

# Delivery

How code gets from a pull request to running in AWS: the checks, the deploy pipelines per tier, the release, PR previews, and the identity each job runs as. Workflow files are in [`.github/workflows/`](../../.github/workflows).

## At a glance

| Tier | What deploys it | Gate |
| --- | --- | --- |
| staging | `Weekly staging deploy` from `main` on Mondays at 03:00 UTC, or a dispatch of `Deploy zkMoney` or a layer-specific workflow | `staging` GitHub environment branch policy |
| dev | `Nightly dev deploy` from `main` at 03:00 UTC, a merge to `main` that publishes the wallet, or a dispatch of `Deploy zkMoney` from a branch | `dev` environment branch policy |
| prod | A `v<semver>` or `v<semver>-bootstrap` tag created by `Release Prod`, or a code-only `Deploy zkMoney` dispatch from `main` | `release-production` reviewers for tags; `production` environment |

```mermaid
flowchart LR
  pr["Pull request"] --> ci["CI checks<br/>ci3.yml"]
  ci --> merge["Merge to main"]
  branch["Deployment branch"] -.->|"dispatch"| stgfull["Deploy zkMoney<br/>target staging"]
  branch -.->|"dispatch"| dev["Deploy zkMoney<br/>target dev"]
  merge --> devwallet["Deploy Dev Wallet<br/>deploy-web-wallet.yml"]
  devwallet --> dev
  merge -->|"03:00 UTC"| nightly["Nightly dev deploy<br/>nightly-dev.yml"]
  nightly --> dev
  merge -->|"Mondays 03:00 UTC"| weekly["Weekly staging deploy<br/>weekly-staging.yml"]
  weekly --> stgfull
  merge --> rel["Release Prod<br/>dispatch on main"]
  rel -->|"creates v tag"| tag["Deploy Production Release"]
  tag --> prodapp["Deploy zkMoney<br/>target prod"]
  prodapp -->|"success; desktop enabled; non-bootstrap"| desktop["Release Web Wallet Desktop"]
  rel -->|"creates relayer/v tag"| relayer["Release oxide-relayer image<br/>Docker Hub"]
```

## Pull request checks

`ci3.yml` starts [CI3](https://github.com/aztec-labs-eng/ci3), which builds and tests everything on one EC2 instance: `ci-fast` on a pull request, `ci-full` with the `ci-full` label and on every push to `main`. [Running every test at once](../conventions/test-all.md) describes it and its goals. A newer push cancels a pull request's run in flight.

For infrastructure, CI3 runs `.github/scripts/tf-check.sh`, and `ci-infra.yml` adds:

| Job | Runs when | Does | Credentials |
| --- | --- | --- | --- |
| `plan-staging-app` | Any `iac/**` or `deployctl` change | `deployctl infra prepare --target staging --pr <n>`; posts the plan as a PR comment | `github-actions-plan-staging` (read-only) |

Prod is never planned on a pull request. Its only PR coverage is CI3's `tf-check` (fmt and validate of every root but `accounts/prod`) plus the staging plan, which runs the same code.

## Dev deployments

`nightly-dev.yml` deploys `dev` every night at 03:00 UTC from `main` through `scheduled-deploy.yml`: it plans the Oxide periphery's unit IDs, deploys the periphery and publishes its app manifest, then calls `Deploy zkMoney` for `dev` with every layer. [Scheduled deployments](../oxide-periphery/nightly-dev.md) describes it. A merge to `main` that changes the wallet's sources or the svc proxy Lambda code runs `Deploy Dev Wallet`, which calls `Deploy zkMoney` for `dev` with only `web_wallet`. A dispatch of `Deploy zkMoney` from a branch still deploys `dev` by hand.

## Staging deployments

`weekly-staging.yml` deploys `staging` every Monday at 03:00 UTC from `main`, as the nightly deploys `dev` ([Scheduled deployments](../oxide-periphery/nightly-dev.md)). Between runs, dispatch `Deploy zkMoney` and tick the layers to ship: only `backend` builds and rolls the backend images (optionally only the `services` named), only `web_wallet` builds and publishes the wallet. AWS staging workflows require a source ref allowed by the `staging` GitHub environment.

| Workflow | Name | Dispatch selection | Does |
| --- | --- | --- | --- |
| `deploy-infra.yml` | CD — App Tier IAC | Select `staging_app`; optionally `plan_only` | Terraform apply or plan of `zkmoney-app` as staging |

## Static-site publishing

**Deploy Websites** (`deploy-websites.yml`) uses one job to build and publish every website for a tier from a `main` commit: marketing at the apex, download and docs, and auth (prod only). A push to `main` publishes staging through `sites-staging`; prod is a dispatch through `sites-production`, whose one approval gates the whole job. `sites-dev` is reserved and dormant; dev is not a dispatch target. The workflow never runs Terraform; hosting is the locally applied `iac/websites` root per environment.

The job builds every site before it requests AWS credentials with the environment's `AWS_ROLE_ARN` variable, then publishes each built `dist/` in turn. `marketing-web-publish.sh` publishes the apex site and keeps staging out of search. `static-sites-publish.sh` publishes the other sites: it reads their hosting facts, validates the index and association JSON, preserves hashed assets, removes obsolete non-asset files, writes the index last, and invalidates the distribution.

Runs are serialized per tier. The dedicated publisher roles are defined in the account roots, trust only their matching sites environment, and are applied locally. Both environments allow only `main` and hold the role variable and the `WEB_WALLET_L1_RPC_URL` secret; only `sites-production` requires reviewers. See [Websites](../../iac/websites/README.md) for the hosting root.

## Deploy zkMoney

`deploy-new-version.yml` deploys one tier end to end from one commit, under one identity. Dispatch it for dev or staging; the release tag calls it for prod. A production dispatch from `main` can select backend, web wallet, or both, with infra and contracts off. See [Web wallet hosting](../../iac/docs/web-wallet-hosting.md#publish) for the wallet-only command and environment requirements.

After a credential-free guard, one job runs `pnpm deployctl deploy`, the same command a workstation runs. Its tracks run at once, and nothing goes live until all of them succeed:

```mermaid
flowchart LR
  images["images<br/>docker build, push to ECR"]
  prepare["prepare<br/>bootstrap"] --> gates["gates"] --> plan["plan<br/>the profile, nothing sent"]
  gates --> terraform["terraform<br/>apply"]
  plan --> contracts["contracts<br/>deploy L2 contracts"]
  plan --> web["wallet<br/>build, baking the plan"]
  images & terraform & contracts & web --> check["check<br/>deployed profile = plan"]
  check --> profile["publish profile version"] --> roll["roll<br/>new task defs, migrations, ECS update"]
  roll --> pubweb["publish wallet"] --> promote["promote<br/>current.json"]
```

On a tier Terraform has never applied, the images, plan, contracts and wallet wait for the apply.

| Input | Default | Effect |
| --- | --- | --- |
| `target` | | `dev` or `staging` on dispatch; `prod` from the tag or a code-only dispatch from `main` |
| `infra`, `contracts`, `backend`, `web_wallet` | all `true` | Pick the layers. A run of one layer takes an 8-core runner. A profile version is promoted only when both `infra` and `contracts` run |
| `services` | all | Dispatch only: the backend services to build and roll, comma-separated |
| `bootstrap_generation` | `false` | First deploy of a new profile generation (new tier, or a `MANIFEST_AZTEC_VERSION` bump) |
| `no_previous_generation` | `false` | Fresh tier with no previous generation; only supplied with `bootstrap_generation` |
| `bootstrap_infra` | `false` | Dev only: create ECS task families before any image exists |

The gates stop the run before Terraform changes anything: environment preflight, `iac/scripts/validate-secrets.sh` (every required SSM value is set), and the Oxide manifest check.

`current.json` moves last, and only after the roll succeeds. A failed run leaves the live profile where it was.

Each newly composed profile writes `shared.previousGenerationProfile`, a version-profile URL or `null`, identifying the final profile of the generation it replaced. On a routine deployment, this reference stays fixed. The snapshot step passes it to profile composition as a job output and the `PREVIOUS_GENERATION_PROFILE` environment variable; the CLI exports the same variable. An empty value writes `null`. The reference names a version document, never `current.json`.

V5 starts the supported profile history, so its bootstrap writes `null`. Later-generation bootstraps read the same tier's preceding-generation `current.json` and capture its version-profile URL. A fresh tier must select `no_previous_generation`, or `--no-previous-generation` with `deployctl deploy --bootstrap-generation`, to write `null`. An unsuccessful lookup stops the config profile snapshot in the gates of `deployctl deploy`, before Terraform apply or deployment. Routine deployments copy the value from the environment's existing `current.json`; they cannot override it. Older profiles may omit the field and remain valid, with a missing reference treated as `null`. The wallet follows previous-generation URLs to discover migration sources; unavailable history does not block active-profile boot. Object-form references and deployment predecessor fields are unsupported.

Disposable v6 environments with the old profile shape must reset their config-service store before deploying this version. Clear `profiles/v6/` and `artifacts/v6/`, remove `profiles/<target>-v6.json` if present, and invalidate the matching CDN paths. Removing only `current.json` is insufficient: bootstrap requires an empty profile prefix, and retained artifact version files can conflict with the restarted version sequence. Keep v5 profiles and artifacts. Bootstrap with `web_wallet: false`, deriving the v5 reference when that tier has one; use `no_previous_generation` only for a tier with no preceding generation. Publish the wallet after promotion. Reset generated sandbox profiles before exercising cutovers.

## Backend roll

How a new image replaces a running service (`packages/tooling/deployctl/bash/backend/roll_services.sh` and `roll_ecs_service.sh`).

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
- Backend images cover `account-service` and `zkmoney-api`. Their Docker build uses their declared dependency closure and needs no wallet SDK build or compiled Noir artifacts. The OIDC JWK cron was deleted with the email paylink removal.
- Terraform reads the running image back (`*_track_deployed_image = true`), so a later apply does not revert a roll.

## Production release

1. Dispatch **Release Prod** (`release-prod.yml`) from `main` with a `version` (and optionally a `commit` on `main`). Choose **App**, **Periphery**, **App Bootstrap**, or **Relayer** in **Release type**. For Periphery, supply JSON with `unit_tag`, `oxide_deployment`, and any optional inputs from `deploy-oxide-periphery.yml`. For Relayer, the `version` is the relayer's own `X.Y.Z` or `X.Y.Z-rc.N`, and a fix for an older line names a `commit` on its `release/relayer-X.Y.x` branch. Review the resolved request before approving. The `plan` publication mode deploys units and stops before publishing an entry.
2. The `validate` job checks the version and commit, and for Relayer that a stable version is newer than every stable release of its `X.Y` line. The `release` job waits for a `release-production` reviewer, then pushes an annotated `v<version>` tag, `v<version>-bootstrap` for App Bootstrap, `periphery-v<version>` with the request JSON for Periphery, or `relayer/v<version>` for Relayer. No branch moves.
3. The tag starts **Deploy Production Release** (`deploy-prod-release.yml`). Periphery tags deploy Oxide periphery from the tag annotation. App and bootstrap tags run `Deploy zkMoney` with `target: prod`. Regular tags deploy all layers. Bootstrap tags select `bootstrap_generation`, deploy infra, contracts, and backend, and skip the web wallet so the generation's profile exists before a wallet build needs it. The production guard rejects bootstrap tags unless `bootstrap_generation: true` and `web_wallet: false`.
4. After `Deploy zkMoney` succeeds, a regular tag calls **Release Web Wallet Desktop** (`release-web-wallet-desktop.yml`) with `target: prod` when the repository variable `WEB_WALLET_DESKTOP_RELEASE_ENABLED` is `true`. Its `needs: zkmoney` dependency keeps it in the same workflow run and waits for profile promotion before the desktop build reads production configuration. Bootstrap tags skip desktop. Installers use the same tagged commit and the version after `v`, and are attached to a draft GitHub release for that tag; publishing the draft remains manual.

Tag pushes start only workflows whose tag filters match. The bootstrap suffix matches the production deployment's explicit second pattern; workflows that match only `v<semver>` do not start. A relayer tag starts only **Release oxide-relayer image** (`release-oxide-relayer.yml`), which publishes the public relayer image to Docker Hub and deploys nothing ([Public releases](../../packages/backend/oxide-relayer/README.md#public-releases)). After the bootstrap succeeds, a regular release or a wallet-only dispatch from `main` can deploy the web wallet against the published profile.

## PR previews

A label on a PR publishes a preview. The build runs the PR's code with no AWS credentials; a separate trusted workflow from `main` publishes the result.

```mermaid
sequenceDiagram
  participant PR as Labeled PR
  participant B as CI build, PR code
  participant G as Deploy preview, main code
  participant S3 as Preview bucket
  participant C as PR comment and deployment

  PR->>B: pull_request event
  B->>B: Build the bundle with no AWS credentials
  B-->>G: workflow_run with the built artifact
  G->>G: Check labels, fork, staleness
  G->>S3: Publish to previews/label-pr-n
  G->>C: Post the preview URL and record a deployment linking to it
```

| Label | Backend | Host |
| --- | --- | --- |
| `preview-staging` | staging | `wallet-pr-<n>.staging.zk.money`, behind the staging wallet password |
| `preview-dev` | dev | `wallet-pr-<n>.dev.zk.money`, hosted in the dev account, public |
| `preview-prod` | prod | `wallet-pr-<n>.preview.zk.money`, hosted in the staging account |
| `preview-keep` | | Stops the nightly cleanup from deleting the preview |

A PR carries at most one of `preview-staging`, `preview-dev` and `preview-prod`. Its deployment is `Preview - web-wallet`, `Preview Dev - web-wallet` or `Preview Prod - web-wallet`, and links to the host.

`cleanup-previews.yml` runs nightly and deletes previews with no upload for three days. Buckets also expire previews after 14 days. Detail: [Web wallet hosting](../../iac/docs/web-wallet-hosting.md#pr-previews).

## Identities

CI uses GitHub OIDC to assume AWS roles. No long-lived AWS keys are stored in GitHub.

| Role | Account | Can do | Trusted for | Wired as |
| --- | --- | --- | --- | --- |
| `github-actions-admin-dev` | dev | Administrator | `environment:dev` | secret `AWS_DEPLOY_ROLE_DEV` |
| `github-actions-admin-plyg` | dev | Administrator | `environment:playground` | secret `AWS_DEPLOY_ROLE_PLYG` in `playground` |
| `github-actions-admin-staging` | staging | Administrator | `environment:staging` | secret `AWS_DEPLOY_ROLE_STAGING` |
| `github-actions-admin-prod` | prod | Administrator | `environment:production` | secret `AWS_DEPLOY_ROLE_PROD` |
| `github-actions-plan-staging` | staging | Read-only, for the app plan | `pull_request` | repo secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN` |
| `github-actions-preview-staging` | staging | Publish and clean up wallet and marketing previews (`previews/*`), read hosting facts, invalidate staging distributions | `environment:preview-deployments` | var `AWS_PREVIEW_ROLE_ARN` in `preview-deployments` |
| `github-actions-preview-dev` | dev | Publish and clean up dev wallet previews (`previews/*`), read four wallet facts | `environment:preview-deployments` | var `AWS_PREVIEW_ROLE_ARN_DEV` in `preview-deployments` |
| `github-actions-static-sites-prod` | prod | Publish the apex, download and docs, and auth sites, read their facts, invalidate account distributions | `environment:sites-production` | var `AWS_ROLE_ARN` in `sites-production` |
| `github-actions-static-sites-staging` | staging | Publish the apex and download and docs sites, read their facts, invalidate account distributions | `environment:sites-staging` | var `AWS_ROLE_ARN` in `sites-staging` |
| `github-actions-maintenance-staging` | staging | Swap wallet pages, read two hosting facts, invalidate staging distributions | `environment:maintenance-staging` | var `AWS_MAINTENANCE_ROLE_ARN` in `maintenance-staging` |
| `github-actions-maintenance-prod` | prod | Swap wallet pages, read two hosting facts, invalidate prod distributions | `environment:maintenance-production` | var `AWS_MAINTENANCE_ROLE_ARN` in `maintenance-production` |
| `github-actions-feature-config-dev` | dev | Publish v6 feature config, read two store facts, invalidate dev distributions | `environment:cdn-dev` | secret `AWS_ROLE_ARN` in `cdn-dev` |
| `github-actions-feature-config-staging` | staging | Publish v6 feature config, read two store facts, invalidate staging distributions | `environment:cdn-staging` | secret `AWS_ROLE_ARN` in `cdn-staging` |
| `github-actions-feature-config-prod` | prod | Publish v6 feature config, read two store facts, invalidate prod distributions | `environment:cdn-production` | secret `AWS_ROLE_ARN` in `cdn-production` |

Rules that keep this safe:

- A pull request can assume only the read-only plan role.
- The admin, plan, preview, feature-config, static-sites and maintenance roles are defined in `iac/accounts/*`, which CI never applies, so no job can change its own permissions.
- Wallet maintenance uses `maintenance-staging` or `maintenance-production` and its environment variable `AWS_MAINTENANCE_ROLE_ARN`. The workflow requires `main` before obtaining credentials. Existing environment protections are preserved; this migration adds none. Its roles are provisioned through the [maintenance role cutover](../../iac/docs/operations.md#maintenance-role-cutover).
- Preview builds run without credentials. The publish job runs the `main` copy of the workflow.
- Wallet and marketing preview publication and cleanup share the narrow staging preview role through the main-only `preview-deployments` environment. Dev wallet previews use the dev preview role from the same environment. Build configuration stays in `Preview`, `preview-dev` and `preview-prod`.

Preview-role provisioning and legacy-role retirement follow the [shared preview role cutover](../../iac/docs/web-wallet-hosting.md#shared-preview-role-cutover).

## Manual workflows

| Workflow | Inputs | Use it to |
| --- | --- | --- |
| Deploy zkMoney | `target`, layer toggles, `services`, `bootstrap_*` | Deploy dev or staging end to end or one layer at a time, or production code layers from `main` |
| CD — App Tier IAC | `staging_app`, `plan_only` | Re-run or preview the staging app apply |
| Deploy Websites | `target` | Build and publish every website for a tier; prod needs one approval |
| Release Prod | `version`, `commit`, `release_type`, `periphery_inputs` | Release the app, periphery or relayer image, or bootstrap a profile generation |
| Web Wallet Maintenance | `target`, `mode`, `page`, `until` | Show a static notice or restore the wallet; shares the target wallet deploy lock |
| Cleanup Expired Previews | none | Run the preview sweep now |

## Known gaps

- No workflow checks `/health` after a deploy. Check by hand: [Operations](../../iac/docs/operations.md#check-a-tier-is-healthy).
- `CD — App Tier IAC` and a dispatched `Deploy zkMoney` for staging can both apply `iac/zkmoney-app` at once. The second waits two minutes on the state lock, then fails. Re-run it.
