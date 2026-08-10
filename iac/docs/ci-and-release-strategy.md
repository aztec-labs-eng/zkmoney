---
title: CI, branch & release strategy
---

# CI, branch & release strategy

How code gets from a PR to production. The step-by-step prod
bring-up lives in [prod-deploy-runbook.md](./prod-deploy-runbook.md); staging's in
[staging-deploy-runbook.md](./staging-deploy-runbook.md).

## Tiers

Two orthogonal axes: the **deployment tier** (shape + AWS account + reviewer
policy) and the **L2 network** the services point at.

| Tier    | Shape                                         | L2 network | Deploy trigger                         | AWS account            |
| ------- | --------------------------------------------- | ---------- | -------------------------------------- | ---------------------- |
| staging | ECS/Fargate + ALB + RDS + CloudFront + WAF    | testnet    | `workflow_dispatch` + `rc*` tag        | shared (non-prod)      |
| prod    | same cloud shape, mainnet                     | mainnet    | `v*` tag (+ dispatch), reviewer-gated  | **separate** (isolated) |

"If staging works, prod works" — prod mirrors staging's shape, so staging is the
real rehearsal.

## Branches

- **`next`** — the integration trunk and the repo's default branch. Every
  feature branch opens a PR into `next`.
- **`main`** — the production **release cursor**: a pointer that only ever
  fast-forwards up `next`'s history to the last commit cleared for prod. Nothing
  is authored on it; it reflects what is (or is about to be) live in prod. A
  ruleset restricts pushes to the deployer GitHub App — humans never move `main`;
  `release-prod.yml` does.
- **feature branches** — `<initials>/<topic>`, PR → `next`.

## Release tags

Releases are cut as tags, and the tag prefix picks the tier:

- **`rc<semver>`** (e.g. `rc-1.2.3`) → **staging** deploy. Cut from `next`;
  validated on staging.
- **`v<semver>`** (e.g. `v1.2.3`) → **prod** deploy, **reviewer-gated**. Cut
  from `main` after promotion.

The prefixes are deliberately **disjoint**: the prod OIDC trust and the prod
workflow trigger both match `v*` only, so an `rc*` tag can never fire a prod
deploy. Never name a release candidate `v…-rc.N` — it starts with `v` and would
trip the prod path. Globs are pinned to `v[0-9]*` / `rc-[0-9]*` so a stray tag
can't trigger a deploy.

Both tags are cut by dispatch workflows (`release-staging.yml` and
`release-prod.yml` — see Workflows below), which push with the deployer
GitHub App's token. A tag ruleset blocks `rc*` / `v*` creation for
everyone except the App, so the workflows are the only path to a release tag.
Tags of both kinds are **immutable** — a tag name maps to exactly one commit,
forever. That bijection is what lets the promote gate trust a tag name as
evidence (below); a re-pointed tag would let a green run for one commit vouch
for another.

## The model: trunk-based promotion

`next` is the trunk; `main` is a **release cursor** that only ever fast-forwards
up `next`'s history. The whole model rests on one principle:

> **A release is a trunk commit that staging has proven, so promotion is always
> a fast-forward.**

Releasability is decided per rc, not held as a standing trunk invariant: cut the
rc when the trunk is in a state you'd ship, and the staging deploy plus
validation prove it. The git mechanics stay trivial — a promotion is
`git merge --ff-only` to the rc commit, nothing more.

## The flow

```
feature branch --PR--> next (trunk)
                         |
                         +-- tag rc-X.Y.Z --> staging deploy --> VALIDATE
                         |
                         v  FF-only, to a staging-proven commit
                        main (release cursor; no commits of its own)
                         |
                         +-- tag vX.Y.Z --> prod deploy (reviewer-gated) --> mainnet
```

`main` is only a pointer you slide up `next` to commits that passed staging.
Dev work should never target `main`.

## The core invariant: `main` ⊆ `next`

Every commit's content on `main` must already exist on `next`. `main` may lag
`next`, never lead it. If code lives on `main` and not on `next`, the next
promotion reverts it or conflicts — the fix silently regresses in prod. Under
FF-only promotion this holds by construction: `main` is always an ancestor of
`next`. The deliberate, temporary exception is a hotfix release branch (below),
where prod briefly runs a commit that sits on neither branch until the next
promotion supersedes it.

## Promote: fast-forward to a staging-proven commit

Staging is the gate, not a formality: `main` only ever moves to a commit that has
a green staging run (`rc-*`) behind it. "Is `next` releasable?" is then *proven*,
not assumed — prod mirrors staging's shape, so staging is the real rehearsal.

The whole release is two workflow dispatches; nothing is pushed by hand:

1. **Cut the rc** — dispatch **Release Staging** (`release-staging.yml`) with a
   bare version (`1.2.0`). It tags the tip of `next` as `rc-1.2.0`, which fires
   the staging deploy. Validate on staging.
2. **Promote** — dispatch **Release Prod** (`release-prod.yml`) with the same
   version, approved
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
of `next`. (GitHub's "N behind" counter is expected and harmless — it just measures
how far the cursor trails the trunk.)

### When the staging deploy fails

rc tags never move, so the remedy depends on why it failed:

- **Transient failure** (flaky runner, ECR/AWS hiccup) — **re-run the failed run
  on the rc tag** from the Actions UI. A re-run updates the same run's
  conclusion, so a green re-run satisfies the promote gate. It also checks out
  the same commit, so the proof stays tied to the rc.
- **The code is broken** — fix on `next`, cut the next patch rc (`rc-1.2.1`),
  promote `v1.2.1`. The burned version number never ships; that's fine — the
  version sequence records attempts, the `v*` tags record what shipped.
- **Do not redeploy staging via `workflow_dispatch` to "fix" a red rc** — the
  promote gate checks the rc tag's own push-triggered run specifically, so a
  dispatch run (even of the identical commit) does not count. Re-run the tag's
  run instead.

## Hotfixes: patch the release line

Promoting a hotfix through `next` ships *everything* on the trunk behind it, and
the trunk usually carries work that isn't ready to deploy — so a prod fix rarely
gets to ride an immediate promotion. The primary hotfix path is a **release
branch** off the deployed tag:

```bash
git switch -c release/v1.0.x v1.0.0
# land the minimal fix here, or cherry-pick -x <sha> if it already exists on next
git push -u origin release/v1.0.x
```

Deploying it: optionally rehearse first with a `deploy-backend-staging.yml`
dispatch on the release branch, then **dispatch `deploy-backend-prod.yml` on the
release branch** — it still runs under `environment: production`, so the same
required reviewers gate the hotfix as gate a normal release. Deliberately, no
workflow can tag this commit: `release-prod.yml` requires an rc and an FF from
`main`, and the tag ruleset blocks a manual `v1.0.1` push. Afterward, have an org
admin (ruleset bypass) tag the deployed commit `v1.0.1` for the record —
rollback-by-tag depends on every deployed commit having its `v*` tag.

Two obligations close the loop:

- **Back-port the fix to `next` immediately** (open a PR the same day). `main`
  never moves during a hotfix — prod temporarily runs a commit the cursor doesn't
  point to — and the next normal promotion supersedes the hotfix in prod. If the
  fix isn't on `next` by then, that promotion silently reverts it.
- **The next planned release must version above the hotfix** (`v1.0.1` shipped →
  the next train is `v1.1.0` or `v1.0.2`, never a reused number). Tags are
  immutable — you never edit one.

**Fix-forward when the trunk allows it:** if the fix can wait for the next
planned release, or the trunk happens to be in a shippable state, just land it on
`next` and run the normal two-dispatch train — no release branch, no divergence
between deployed state and trunk, and the staging run validates the whole train.
Prefer it when the timing works; the release branch exists because it usually
doesn't.

## Baseline reset

To make `main` a clean cursor reset it onto a
staging-proven `next` commit. A hotfix does not create that state: `main`
never moves during one, so the next promotion is a plain FF. A reset (not a merge) is required: to make `main` an ancestor of `next`, which is what unlocks FF-forever afterward.
A merge would leave a `main`-only merge commit and trap you in merge-forever.

A diverged `main` deliberately has no workflow path: `release-prod.yml` is
FF-only and fails the run so the divergence is looked at, never auto-discarded.
The reset is **manual**, by someone on the `main` ruleset's bypass list (org
admin):

```bash
git fetch origin
git switch main
git reset --hard <staging-proven-next-sha>       # `origin/next` for the tip
git push --force-with-lease origin main
```

This is the one sanctioned force-push of `main`. Before running it, audit
what `main` carries that `next` doesn't and confirm none of it is unique,
unshipped work:

```bash
git diff --stat origin/next origin/main
comm -23 <(git ls-tree -r --name-only origin/main | sort) \
         <(git ls-tree -r --name-only origin/next | sort)
```

Anything genuinely `main`-only is an invariant violation to port back to `next`
first, never to discard blindly. A reset moves the branch pointer only — it does not
delete commits or touch tags: existing `v*` tags keep pointing at their commits and
stay deployable.


## Workflows (`.github/workflows/`)

- **`release-staging.yml`** ("Release Staging") — `workflow_dispatch`,
  `environment: staging`. Takes a bare version (`1.2.0`), tags the tip of
  `next` as `rc-1.2.0` with the deployer App token. The pushed tag fires the
  staging deploy.
- **`release-prod.yml`** ("Release Prod") — `workflow_dispatch`, `environment: production`
  (required reviewers approve the promotion). Takes the bare version; verifies
  `rc-X.Y.Z` exists with a green staging deploy run, FFs `main` to it, tags
  `vX.Y.Z` — firing the prod deploy. FF-only: a diverged `main` fails the run,
  healed by a manual admin reset (above). All pushes use the deployer App token,
  the only identity the `main` and tag rulesets let through.
- **`deploy-backend-staging.yml`** — `rc-[0-9]*` tag push + `workflow_dispatch`.
  Builds the service images, pushes to the `obsidion-staging` ECR, registers a
  task-def revision, rolls each ECS service. `environment: staging`. Note a
  dispatch run does not satisfy the promote gate — only the rc tag's push run
  does.
- **`deploy-backend-prod.yml`** — `v[0-9]*` tag + `workflow_dispatch`. Same
  pipeline against the `obsidion-prod` tier. `environment: production`
  (reviewer-gated); no build cache (from-scratch, deterministic prod images).
  The dispatch trigger doubles as the hotfix deploy path (above).
- **`deploy-contracts-staging.yml`** — deploy contracts + publish the
  address registry to S3/CloudFront. A prod contracts workflow is still to come.
- **`ci-infra.yml`** ("CI — Infra") and **`deploy-infra.yml`** ("Deploy Infra") — Terraform
  `check`/`plan`/`apply` for the `iac/accounts/*` roots and the joint `iac/deployment`
  root (one flagged root, both tiers), replacing the four
  `upgrade-{staging,prod}-{core,app}-infra.yml` workflows, which shared one job body and differed
  only in root, role, environment, and which triggers reached which job. Those differences are now
  explicit. The split is on the credential boundary, not plan-vs-apply: `ci-infra.yml` is a
  `workflow_call` callee of `ci.yml` holding `check` + `plan`, `deploy-infra.yml` is
  push/dispatch-only and holds `apply` — so a PR never lists an apply job it could not run.
  `ci-infra.yml` is one ungated `check` — `fmt -check -recursive` over the whole tree, then
  validate each root — plus a plan job per staging-credentialed target (accounts/nonprod, and
  the joint root as staging). `deploy-infra.yml` is one apply job per root+environment. There
  is no root table: the plan and apply jobs pass `${{ github.job }}` to their script and
  `tf-root.sh` derives the root — and, for the joint root, the `-var environment` flag — from
  the job id, so a job cannot act on another's.
  Apply jobs carry their environment and role literally. `detect-domains.mjs` computes the flags for
  both events — `ci.yml` for the PR, `deploy-infra.yml`'s own `detect` for the push. Deliberately outside the whole tag/promotion model — none of this infra ships with
  an app release, so nothing here waits on an `rc*`/`v*` cut.
  - `check` — `fmt -check -recursive` over all of `iac/`, then `init -backend=false` + validate
    across the three roots in parallel. No AWS credentials, no OIDC, no environment, and no
    flag; the only job that runs with nothing in the loop.
  - `plan` — the two staging roots only, assuming `github-actions-infra-staging-plan` (read-only)
    via plain `pull_request`. No environment gate: that role's trust accepts subject
    `repo:<repo>:pull_request`, which an `environment:` would replace and break. CODEOWNERS
    approval on `/iac/` is the human gate for merging; plan itself mutates nothing.
  - `apply` — each job names its `environment:` literally (`staging` for the staging pair,
    `infra-core` for accounts/prod, `production` for prod/app) and its tier's read-write role. The staging pair
    and accounts/prod fire on a merge to `next` or a dispatch; prod/app is dispatch-only and verifies
    the dispatched ref is `main`'s current HEAD via the GitHub API first, so it can't become a side
    door around the fast-forward-only promotion invariant above. A `plan_only` input previews
    without applying, under the same environment gate either way. Concurrency is per-root, so a
    staging apply never queues behind a prod one.

  **Prod roots never plan on a PR.** `github-actions-infra-core-plan`'s trust accepts
  `environment:infra-core` only, so an accounts/prod plan job could not run without a reviewer releasing
  the token — which would put a human in the merge path of any required status check. Prod reaches
  AWS solely via push/dispatch behind its environments, and `apply` re-plans before applying
  regardless. The `core-infra` label went with it (no PR-triggered prod plan is left for it to
  gate), as did accounts/prod's `pull_request_target` fork path, which is unreachable while forking is
  off on the repo and org-wide — restore it from git history before re-enabling forks. The accepted
  cost is that a broken prod plan surfaces at dispatch rather than at review; the real fix is prod
  and staging sharing parameterised roots so a staging plan proves the prod shape.

  Staging's two roles are defined once, in `accounts/nonprod/oidc.tf`, and shared by both staging
  roots — a resource's ARN doesn't depend on which root's `*.tf` declared it, so one policy scoped
  by AWS service family + `local.name_prefix` covers both without per-root roles. The apply role is
  deliberately broader than accounts/prod's — wildcarded per service family, ARN/prefix-scoped wherever
  `local.name_prefix` makes that mechanical, plus two statements (address-registry CloudFront
  invalidation, the WAF ACL) widened to `Resource "*"` rather than referencing `app`'s live module
  outputs from `core` — since CODEOWNERS + the branch policy + the OIDC trust (`environment:staging`
  only) already gate the merge before it runs.
- CODEOWNERS (`.github/CODEOWNERS`, `/iac/` scope) requires one of a fixed reviewer set to approve
  every `iac/**` PR before it can merge to `next` — the human gate that lets staging's apply role
  stay broader without chasing core's enumerated least-privilege.
- Both backend workflows share ~90% of their logic. The planned cleanup is to
  extract a reusable `deploy-backend.yml` (`on: workflow_call`) and reduce
  staging + prod to thin callers that differ only in inputs (tier, environment,
  name-prefix, role, cache) — so the pipeline is maintained in one place.

