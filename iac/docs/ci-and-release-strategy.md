---
title: CI, branch & release strategy
---

# CI, branch & release strategy

How code gets from a PR to production, and how the prod tier is secured. The step-by-step prod
bring-up lives in [prod-deploy-runbook.md](./prod-deploy-runbook.md); staging's in
[staging-deploy-runbook.md](./staging-deploy-runbook.md).

## Tiers

Two orthogonal axes: the **deployment tier** (shape + AWS account + reviewer
policy) and the **L2 network** the services point at.

| Tier    | Shape                                         | L2 network | Deploy trigger                         | AWS account            |
| ------- | --------------------------------------------- | ---------- | -------------------------------------- | ---------------------- |
| dev     | single-VM Docker Compose (SSM SendCommand)    | testnet    | branch / dispatch                      | shared                 |
| staging | ECS/Fargate + ALB + RDS + CloudFront + WAF    | testnet    | `workflow_dispatch` + `rc*` tag        | shared with dev        |
| prod    | same cloud shape, mainnet                     | mainnet    | `v*` tag (+ dispatch), reviewer-gated  | **separate** (isolated) |

"If staging works, prod works" — prod mirrors staging's shape, so staging is the
real rehearsal.

## Branches

- **`alpha`** — the integration trunk and the repo's default branch. Every
  feature branch opens a PR into `alpha`.
- **`main`** — the production **release cursor**: a pointer that only ever
  fast-forwards up `alpha`'s history to the last commit cleared for prod. Nothing
  is authored on it; it reflects what is (or is about to be) live in prod. A
  ruleset restricts pushes to the deployer GitHub App — humans never move `main`;
  `cut-release-tag.yml` does.
- **feature branches** — `<initials>/<topic>`, PR → `alpha`.

## Release tags

Releases are cut as tags, and the tag prefix picks the tier:

- **`rc<semver>`** (e.g. `rc-1.2.3`) → **staging** deploy. Cut from `alpha`;
  validated on staging.
- **`v<semver>`** (e.g. `v1.2.3`) → **prod** deploy, **reviewer-gated**. Cut
  from `main` after promotion.

The prefixes are deliberately **disjoint**: the prod OIDC trust and the prod
workflow trigger both match `v*` only, so an `rc*` tag can never fire a prod
deploy. Never name a release candidate `v…-rc.N` — it starts with `v` and would
trip the prod path. Globs are pinned to `v[0-9]*` / `rc[-0-9]*` so a stray tag
can't trigger a deploy.

Both tags are cut by dispatch workflows (`cut-rc-tag.yml` and
`cut-release-tag.yml` — see Workflows below), which push with the deployer
GitHub App's token. A tag ruleset blocks `rc[-0-9]*` / `v[0-9]*` creation for
everyone except the App, so the workflows are the only path to a release tag.
Tags of both kinds are **immutable** — a tag name maps to exactly one commit,
forever. That bijection is what lets the promote gate trust a tag name as
evidence (below); a re-pointed tag would let a green run for one commit vouch
for another.

## The model: trunk-based promotion

`alpha` is the trunk; `main` is a **release cursor** that only ever fast-forwards
up `alpha`'s history. The whole model rests on one principle:

> **A release is a trunk commit that staging has proven, so promotion is always
> a fast-forward.**

Releasability is decided per rc, not held as a standing trunk invariant: cut the
rc when the trunk is in a state you'd ship, and the staging deploy plus
validation prove it. The git mechanics stay trivial — a promotion is
`git merge --ff-only` to the rc commit, nothing more.

## The flow

```
feature branch --PR--> alpha (trunk)
                         |
                         +-- tag rc-X.Y.Z --> staging deploy --> VALIDATE
                         |
                         v  FF-only, to a staging-proven commit
                        main (release cursor; no commits of its own)
                         |
                         +-- tag vX.Y.Z --> prod deploy (reviewer-gated) --> mainnet
```

`main` is never a place you *work* — it is a pointer you slide up `alpha` to the
last commit that passed staging.

## The core invariant: `main` ⊆ `alpha`

Every commit's content on `main` must already exist on `alpha`. `main` may lag
`alpha`, never lead it. If code lives on `main` and not on `alpha`, the next
promotion reverts it or conflicts — the fix silently regresses in prod. Under
FF-only promotion this holds by construction: `main` is always an ancestor of
`alpha`. The deliberate, temporary exception is a hotfix release branch (below),
where prod briefly runs a commit that sits on neither branch until the next
promotion supersedes it.

## Promote: fast-forward to a staging-proven commit

Staging is the gate, not a formality: `main` only ever moves to a commit that has
a green staging run (`rc-*`) behind it. "Is `alpha` releasable?" is then *proven*,
not assumed — prod mirrors staging's shape, so staging is the real rehearsal.

The whole release is two workflow dispatches; nothing is pushed by hand:

1. **Cut the rc** — dispatch `cut-rc-tag.yml` with a bare version (`1.2.0`). It
   tags the tip of `alpha` as `rc-1.2.0`, which fires the staging deploy.
   Validate on staging.
2. **Promote** — dispatch `cut-release-tag.yml` with the same version, approved
   by the `production` environment's required reviewers. The workflow verifies
   `rc-1.2.0` exists **and** its staging deploy run concluded green, fast-forwards
   `main` to that exact commit, then tags it `v1.2.0` — which fires the prod
   deploy. Reviewer approval of the dispatch is the human attestation that
   staging was actually validated; the rc check is the structural half of the
   gate.

You choose *how far* to promote (the cutoff), never *which* commits — the cutoff
is fixed at rc-cut time, since the rc tags the trunk tip at that moment.
Everything up to it ships; work that shouldn't ship yet either waits on its
feature branch or rides a later train. No merge commits, no force-push; `main`
stays 0-ahead and always an ancestor
of `alpha`. (GitHub's "N behind" counter is expected and harmless — it just measures
how far the cursor trails the trunk.)

### When the staging deploy fails

rc tags never move, so the remedy depends on why it failed:

- **Transient failure** (flaky runner, ECR/AWS hiccup) — **re-run the failed run
  on the rc tag** from the Actions UI. A re-run updates the same run's
  conclusion, so a green re-run satisfies the promote gate. It also checks out
  the same commit, so the proof stays tied to the rc.
- **The code is broken** — fix on `alpha`, cut the next patch rc (`rc-1.2.1`),
  promote `v1.2.1`. The burned version number never ships; that's fine — the
  version sequence records attempts, the `v*` tags record what shipped.
- **Do not redeploy staging via `workflow_dispatch` to "fix" a red rc** — the
  promote gate checks the rc tag's own push-triggered run specifically, so a
  dispatch run (even of the identical commit) does not count. Re-run the tag's
  run instead.

## Hotfixes: patch the release line

Promoting a hotfix through `alpha` ships *everything* on the trunk behind it, and
the trunk usually carries work that isn't ready to deploy — so a prod fix rarely
gets to ride an immediate promotion. The primary hotfix path is a **release
branch** off the deployed tag:

```bash
git switch -c release/v1.0.x v1.0.0
# land the minimal fix here, or cherry-pick -x <sha> if it already exists on alpha
git push -u origin release/v1.0.x
```

Deploying it: optionally rehearse first with a `deploy-backend-staging.yml`
dispatch on the release branch, then **dispatch `deploy-backend-prod.yml` on the
release branch** — it still runs under `environment: production`, so the same
required reviewers gate the hotfix as gate a normal release. Deliberately, no
workflow can tag this commit: `cut-release-tag.yml` requires an rc and an FF from
`main`, and the tag ruleset blocks a manual `v1.0.1` push. Afterward, have an org
admin (ruleset bypass) tag the deployed commit `v1.0.1` for the record —
rollback-by-tag depends on every deployed commit having its `v*` tag.

Two obligations close the loop:

- **Back-port the fix to `alpha` immediately** (open a PR the same day). `main`
  never moves during a hotfix — prod temporarily runs a commit the cursor doesn't
  point to — and the next normal promotion supersedes the hotfix in prod. If the
  fix isn't on `alpha` by then, that promotion silently reverts it.
- **The next planned release must version above the hotfix** (`v1.0.1` shipped →
  the next train is `v1.1.0` or `v1.0.2`, never a reused number). Tags are
  immutable — you never edit one.

**Fix-forward when the trunk allows it:** if the fix can wait for the next
planned release, or the trunk happens to be in a shippable state, just land it on
`alpha` and run the normal two-dispatch train — no release branch, no divergence
between deployed state and trunk, and the staging run validates the whole train.
Prefer it when the timing works; the release branch exists because it usually
doesn't.

## Baseline reset

To make `main` a clean cursor — once when adopting the model, or to heal any
state where `main` has stopped being an ancestor of `alpha` — reset it onto a
staging-proven `alpha` commit. (A hotfix does not create that state: `main`
never moves during one, so the next promotion is a plain FF.) A reset (not a merge) is required: only a reset
makes `main` an ancestor of `alpha`, which is what unlocks FF-forever afterward.
A merge would leave a `main`-only merge commit and trap you in merge-forever.

The reset is the **`force=true` path of `cut-release-tag.yml`**: dispatch with
the version, `force=true`, and the version re-typed as `confirm_reset` (the
typed confirmation is the second factor — environment approval happens before
the job runs, so the reviewer never sees the divergence). Instead of
fast-forwarding, the workflow resets `main` to the rc commit and force-pushes,
printing the discarded `main`-only commits into the run log as the audit
record.

This is the one sanctioned force-push of `main`. Before dispatching it, audit
what `main` carries that `alpha` doesn't and confirm none of it is unique,
unshipped work:

```bash
git diff --stat origin/alpha origin/main
comm -23 <(git ls-tree -r --name-only origin/main | sort) \
         <(git ls-tree -r --name-only origin/alpha | sort)
```

Anything genuinely `main`-only is an invariant violation to port back to `alpha`
first, never to discard blindly. A reset moves the branch pointer only — it does not
delete commits or touch tags: existing `v*` tags keep pointing at their commits and
stay deployable.

## Config, migrations, rollback, mobile

- **Prod config & IaC ride the same train.** `deployed-contracts.json`, the prod
  `*.tf` vars, registry labels — all flow `alpha` → staging → FF like code. Never
  hand-edit them on `main`; an out-of-band edit is how `main` ends up serving state
  `alpha` never had.
- **Migrations are expand-contract.** Every schema/state/contract migration must be
  forward-compatible, so a promoted commit never assumes a migration the previously
  live version hadn't already run — a promotion must stay safe to roll back.
- **Rollback is orthogonal and free.** Prod deploys from immutable `v*` tags and
  immutable ECR images (`<service>-<sha>`), so rollback is redeploying the previous
  tag. The FF-cursor model never complicates this — tags are independent refs.
- **Mobile is a parallel track.** This train governs the backend, IaC, and contracts
  (what `deploy-backend-prod` ships). The app releases on its own cadence via
  TestFlight / App Store, versioned separately but built from a known trunk commit —
  don't fold native app releases into the `v*` server-deploy tags.

## Workflows (`.github/workflows/`)

- **`cut-rc-tag.yml`** — `workflow_dispatch`, `environment: staging`. Takes a
  bare version (`1.2.0`), tags the tip of `alpha` as `rc-1.2.0` with the
  deployer App token. The pushed tag fires the staging deploy.
- **`cut-release-tag.yml`** — `workflow_dispatch`, `environment: production`
  (required reviewers approve the promotion). Takes the bare version; verifies
  `rc-X.Y.Z` exists with a green staging deploy run, FFs `main` to it, tags
  `vX.Y.Z` — firing the prod deploy. `force=true` + `confirm_reset` is the
  baseline-reset path (above). All pushes use the deployer App token, the only
  identity the `main` and tag rulesets let through.
- **`deploy-backend-staging.yml`** — `rc[-0-9]*` tag push + `workflow_dispatch`.
  Builds the service images, pushes to the `obsidion-staging` ECR, registers a
  task-def revision, rolls each ECS service. `environment: staging`. Note a
  dispatch run does not satisfy the promote gate — only the rc tag's push run
  does.
- **`deploy-backend-prod.yml`** — `v[0-9]*` tag + `workflow_dispatch`. Same
  pipeline against the `obsidion-prod` tier. `environment: production`
  (reviewer-gated); no build cache (from-scratch, deterministic prod images).
  The dispatch trigger doubles as the hotfix deploy path (above).
- **`deploy-contracts-{dev,staging}.yml`** — deploy contracts + publish the
  address registry to S3/CloudFront. A prod contracts workflow is still to come.
- Both backend workflows share ~90% of their logic. The planned cleanup is to
  extract a reusable `deploy-backend.yml` (`on: workflow_call`) and reduce
  staging + prod to thin callers that differ only in inputs (tier, environment,
  name-prefix, role, cache) — so the pipeline is maintained in one place.

## Securing the prod environment

- **Account isolation.** Prod runs in its own AWS account with its own tfstate
  bucket (`obsidion-tfstate-prod`), so a dev/staging mistake can't reach prod.
- **No static credentials — GitHub OIDC.** CI assumes the
  `github-actions-admin-prod` role (`iac/iam/prod`) via OIDC. Its trust policy
  admits exactly two subjects: `repo:<org>/<repo>:environment:production` and
  `repo:<org>/<repo>:ref:refs/tags/v*`. The role carries a permissions boundary
  and (for now) `AdministratorAccess` — the boundary plus the environment gate
  are the live controls; scoping the policy down is a follow-up.
- **Human approval gate.** The `production` GitHub Environment has required
  reviewers. Every prod deploy pauses for approval before any AWS-touching job
  runs — and running in that environment is also what emits the
  `environment:production` OIDC subject the role trusts.
- **Signing keys in KMS.** account-service's two signing-only operator roles are
  KMS keys: **domainOwner** (BYOK, offline-backed — a non-rotatable root key; a
  leak can mint arbitrary names, so `FREEZE` is the only fast stop) and
  **paymaster-signer** (AWS-generated, non-extractable, rotatable via
  `setSigner`). The task role gets a scoped `kms:Sign` grant. The **bundler** is
  kept a raw hot key in SSM (it broadcasts + manages a nonce; rotatable).
- **Secrets never in the repo or state.** SSM SecureString (KMS-encrypted),
  seeded out-of-band; the `service-secret` module writes `REPLACE` shells with
  `ignore_changes = [value]`, and `validate-secrets.sh` fails a deploy if any
  `REPLACE` sentinel remains.
- **Network.** The ALB only accepts CloudFront-origin-prefix ingress (direct ALB
  hits are refused); a CloudFront-scoped WAF fronts every public service (rate
  limit on; anonymous-IP blocklist deliberately **off** — this is a privacy
  wallet). DNS is in-account (`zk.money` lives in the prod account).
- **Immutable, cache-free images.** ECR is immutable (`<service>-<sha>`); prod
  builds use no cache, so an image is a deterministic function of the tagged
  commit + pinned toolchain — no stale/poisoned layer can enter a mainnet
  artifact.
- **Data.** RDS is multi-AZ, deletion-protected, and takes a final snapshot on
  destroy.
- **account-service specifics.** Singleton (in-process bundler nonce), App-Attest
  gate (fail-closed), funding monitor, and three fail-closed startup preflights
  (P-256 precompile, bundler allowlisted, paymaster signer matches).
