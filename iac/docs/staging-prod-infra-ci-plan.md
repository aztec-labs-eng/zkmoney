---
title: Staging + prod infra-apply CI — implementation plan
---

# Staging + prod infra-apply CI — implementation plan

Handoff doc for a fresh session. Root cause this fixes: nobody auto-applies Terraform for
`iac/envs/staging` or `iac/envs/prod` — only app-code deploys go through CI (tag-gated). Real
infra changes only ever land via a human's local `terraform apply`, which is how staging/prod
drifted from `next` undetected (see the `#710`/`#755` drift found while building
`upgrade-core.yml`). This plan gives infra changes the same CI rigor `upgrade-core.yml` already
has for `iac/envs/core/*`, adapted per tier. Read `.github/workflows/upgrade-core.yml` and
`iac/envs/core/oidc/main.tf` first — same shape, applied at a bigger scale, and every gotcha hit
while building those (see their commit history on `rq/prod-oidc-role-into-envs`) will very likely
recur here. Don't rediscover them the hard way.

## Decisions already made — don't re-derive, don't re-ask

- `dev` tier is gone (#825, already merged). Scope is `staging` + `prod` only.
- **Two workflows, not one**: `upgrade-staging-infra.yml` and `upgrade-prod-infra.yml`. Different
  trigger shapes and blast radii; not worth a shared mega-conditional.
- Keep the plan/apply role split from `upgrade-core.yml` (read-only plan role, no environment
  gate; read-write apply role, environment-gated). This was explicitly reaffirmed, not just
  carried over by default — the plan-visibility-before-merge property matters here.
- CODEOWNERS scope is `iac/**` only, for now. **Do NOT** wire `check`/`plan` as required status
  checks yet — that's an explicit long-term follow-up the user is tracking separately. Don't add
  it as a "while I'm here" improvement.
- Staging's *existing* `github-actions-staging` role (used by `deploy-backend-staging.yml`,
  defined in `iac/envs/staging/main.tf`'s `module "oidc"`) is deploy-only: SSM param read,
  `kms:Decrypt`, ECR push, ECS roll, `lambda:UpdateFunctionCode`, `iam:PassRole` on existing task
  roles. It **cannot** run `terraform apply` against the rest of the stack (no VPC/RDS/ALB/etc
  permissions at all). A new, separate role is required — do not extend the existing one, and do
  not touch its module block.
- Staging's new infra-apply role is explicitly allowed to be **broader** than core's roles — this
  was the user's deliberate call, not a shortcut to skip. Reasoning: every merge to `next` will
  require CODEOWNERS approval first; the `staging` GitHub Environment's deployment-branch policy
  will be scoped to `next`; the new role's OIDC trust will be scoped to `environment:staging`
  only. Given those three layers, tighten reasonably (wildcard by service family, scope by
  ARN/prefix where the `local.name_prefix` naming convention makes that mechanical) but don't
  chase the same action-by-action least-privilege core went through — assume the CODEOWNER
  approving the merge isn't malicious. This is a stated design constraint, not something to
  second-guess mid-implementation.
- Prod stays `workflow_dispatch`-only, gated by the human-approval `production` GitHub
  Environment, **at all times** — no event ever auto-applies prod. No exceptions, no "just this
  once" dispatch path that skips the gate.
- Prod reuses the existing `github-actions-admin-prod` role (`AdministratorAccess`) and existing
  `production` environment — no new prod role, no new prod secret. Flagged as revisitable later
  if someone wants to narrow it; not required for this plan.
- Prod's dispatch must be pinned to `main`'s current HEAD, verified in-workflow — never trust
  `workflow_dispatch`'s ref picker alone, or this becomes a side door around the promotion
  invariant (`main` only ever fast-forwards from a staging-proven `next` commit — see
  [CI, branch & release strategy](./ci-and-release-strategy.md#the-model-trunk-based-promotion)).

## Account topology — read this before touching credentials

Per [iac/README.md's Tiers table](../README.md#tiers): **staging shares an AWS account with the
now-removed dev tier**; **prod is a separate, isolated account**. The new staging role is created
in the *shared* account, with different credentials than the prod work already done on this
branch (`iac/envs/core`, `iac/envs/prod`'s admin-role move — both prod-account work). Confirm
which `AWS_PROFILE` maps to the shared account before running anything against
`iac/envs/staging`.

## `upgrade-staging-infra.yml`

Root: `iac/envs/staging` — **one** monolithic root (VPC/ALB/RDS/ECS/ECR/WAF/CloudFront/
address-registry/secrets/paylink-lambdas/account-service/email-registry all in one state), not
core's multi-subdirectory pattern. No `detect` job needed — just three fixed-path jobs.

1. **`check`** — fmt + validate, no credentials. Same trigger shape as `upgrade-core.yml`'s
   `check` (fires on `ready_for_review`, or `synchronize` on an already-non-draft PR). Paths:
   `iac/envs/staging/**`, `iac/modules/**`.
2. **`plan`** — assumes a new read-only role (`github-actions-infra-staging-plan`), no
   environment gate (CODEOWNERS approval is the human gate for *merging*; plan itself can't
   mutate anything, same reasoning as core's plan role). Trigger: plain `pull_request`, same
   paths as `check` — **no label gate**, unlike core's fork-labeled path. There's no
   fork-contributor scenario to design around here yet; if that changes, borrow core's
   `pull_request_target` + label pattern rather than inventing a new one. Comment-on-PR logic:
   reuse `upgrade-core.yml`'s exact jq/marker/comment steps verbatim, including the `// []`
   null-coalescing fix (a zero-change plan omits `resource_changes` entirely — this bit core in
   CI, don't relearn it here).
3. **`apply`** — assumes a new read-write role (`github-actions-infra-staging`). Trigger:
   `push: branches: [next]` on the same paths, plus `workflow_dispatch` as a manual escape hatch.
   Runs in the **existing** `staging` GitHub Environment. Re-plans then applies that exact plan
   file (same plan-then-apply-atomically pattern as every other apply job in this repo).

### New Terraform

In `iac/envs/staging/main.tf`, additive — don't touch the existing `module "oidc"`:

- `github-actions-infra-staging` (read-write) — `allowed_refs = ["environment:staging"]`.
- `github-actions-infra-staging-plan` (read-only) — `allowed_refs = ["pull_request"]`.
- **Both** need `iam:ListOpenIDConnectProviders` + `iam:GetOpenIDConnectProvider` (Resource `"*"`
  — unavoidable, no ARN support) for the same `data "aws_iam_openid_connect_provider"` lookup
  pattern core uses. This bit core in CI on the very first real plan run.
- **Both** need `iam:Get*` + `iam:List*` wildcarded and scoped to their own two role ARNs
  (self-role read, needed because Terraform refreshes every resource in state before planning,
  regardless of which role is running). Core discovered this by enumerating exact actions three
  times in a row and getting it wrong each time (`GetRole`, then `+GetRolePolicy`, then
  `+ListRolePolicies`) before switching to the wildcard — start with the wildcard here, don't
  repeat that loop.

### IAM policy for `github-actions-infra-staging` — starting point, not a final answer

One wildcarded statement per AWS service family the staging modules actually touch (check
`iac/envs/staging/main.tf`'s `module` blocks for the current list before finalizing), scoped by
ARN/prefix wherever `local.name_prefix` makes that mechanical, `Resource "*"` only where the AWS
API genuinely has no resource-level ARN support (same exception pattern as core's Route53/
KMS-create statements). "Fairly relaxed" is the overall calibration (see Decisions above) — but
where a family's resource ARN is deterministic from `local.name_prefix` *before* the resource
exists (a named ECS cluster, an ECR repo, an ALB, a WAF web ACL, an EventBridge rule — all named by
Terraform, not assigned an opaque ID at creation), scope it. Reserve genuine `Resource "*"` for
families where AWS gives no ARN naming control at all (CloudFront distribution IDs and ACM
certificate ARNs are both assigned at creation, not chosen) or provides no resource-level
permissions on the actions we need (most `ec2:*` VPC-family actions):

- `ec2:*`, `Resource "*"` — VPC, subnets, security groups, NAT, IGW, route tables, ENIs. Most of
  these actions have no resource-level permission support; don't spend time chasing partial
  coverage here.
- `elasticloadbalancing:*` scoped to `${local.name_prefix}-*` ALB/target-group/listener ARNs (ELB
  supports resource-level perms on these; the names are ours to choose, so scope them)
- `rds:*` scoped to `${local.name_prefix}-*` db-instance/cluster ARNs
- `ecs:*` scoped to `${local.name_prefix}-*` cluster/service/task-definition ARNs
- `ecr:*` scoped to `${local.name_prefix}-*` repo ARNs (repo management — distinct from the deploy
  role's push-only scope)
- `wafv2:*` scoped to `${local.name_prefix}-*` web-ACL ARNs
- `cloudfront:*` / `acm:*`, `Resource "*"` — distribution IDs and cert ARNs are assigned at
  creation, not named by us, so there's no prefix to scope against
- `s3:*` scoped to the address-registry bucket + the tfstate bucket/prefix this root uses
- `route53:*` (records only — staging doesn't own the zone; `iac/envs/core/dns` does)
- `lambda:*` scoped to `${local.name_prefix}-*` function ARNs (paylink)
- `dynamodb:*` scoped to the paylink table
- `kms:*` scoped to staging's signing keys
- `ssm:*` scoped to `/obsidion/staging/*` (this role *creates* parameter shells; the deploy role
  only reads, so don't just copy its narrower SSM statement)
- `logs:*` scoped to `${local.name_prefix}-*` log groups
- `events:*` scoped to `${local.name_prefix}-*` EventBridge rule ARNs (the jwk-cron rule)
- `iam:*` scoped to `${local.name_prefix}-*` role/policy ARNs, plus `iam:PassRole` on those same
  ARNs, plus the OIDC-provider-lookup and self-role-read grants above

Expect to iterate this against a real `terraform plan`/`apply` the same way core's policy was
iterated — start here, run it with real credentials, add whatever specific gap the next
`AccessDenied` reveals, and prefer widening the existing family statement over bolting on a new
narrowly-enumerated action when the same gap recurs (the wildcard-over-enumeration lesson from
core applies to every statement here, not just the self-role-read one). The ARN-scoping calls
above are the "easy wins" — don't let a gap there tempt you into loosening back to `Resource "*"`
on those families; widen the *action* set within the existing ARN scope first.

### GitHub-side setup for staging

Needs real access — do this in the new session:

- Check the `staging` GitHub Environment's current deployment-branch policy (it must already
  allow `rc-*` tags, used by `deploy-backend-staging.yml`). **Add** `next` as an allowed branch —
  do **not** remove or replace the existing tag pattern, or the app-deploy workflow breaks.
- New secret `AWS_DEPLOY_ROLE_STAGING_INFRA`, scoped to the `staging` environment (apply role's
  ARN).
- New secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN`, repo-level, **not** environment-scoped (plan
  carries no environment — same reasoning as `AWS_DEPLOY_ROLE_CORE_PLAN`).
- Set both to a placeholder first if doing the GitHub-side setup before the roles exist in AWS —
  same two-step sequence used for `infra-core`.

## `upgrade-prod-infra.yml`

Root: `iac/envs/prod` — also one monolithic root. No `detect` job.

**Two jobs**, not one — `check` and a gated `plan-and-apply` job. The gate ("gated at all
times") applies to the credentialed job only; `check` needs no credentials and no gate, same as
every other tier's `check`:

1. **`check`** — fmt + validate, no credentials. Trigger: `pull_request` on paths
   `iac/envs/prod/**`, `iac/modules/**` (same path/trigger shape as staging's `check` — gives plan
   visibility on every PR touching prod, before anyone dispatches an apply).
2. **`plan-and-apply`** — the gated job:
   - Trigger: `workflow_dispatch` only. No `push`, no other trigger.
   - Required `workflow_dispatch` input: `plan_only` (boolean). This is a first-class part of the
     job, not an optional extra — the job **always** plans; it applies only when `plan_only` is
     `false`. This is how an approver previews a prod change without committing to apply in the
     same gated run, and it's the only preview path prod has (no PR-triggered plan role for prod,
     unlike staging/core).
   - Before doing anything else, verify the triggering ref is `main`'s current HEAD (e.g. compare
     `github.sha` against `main`'s HEAD via the API in an early step) and fail loudly if it isn't.
     Do not rely on the `workflow_dispatch` ref picker alone to enforce this.
   - `environment: production` (existing) — reviewer-gated, same reviewers as everywhere else in
     this repo (confirm current membership before assuming — it was `randyquaye`/`michaelelliot`/
     `porco-rosso-j` as of this plan). The gate applies whether or not `plan_only` is set — a
     plan-only run still assumes the admin role and still deserves a human sign-off before it
     runs, not just before the apply half.
   - Assumes the existing `github-actions-admin-prod` role via the existing `AWS_DEPLOY_ROLE_PROD`
     secret. No new role, no new secret.

## CODEOWNERS

New file: `.github/CODEOWNERS`. Entry: `/iac/ @<reviewer-1> @<reviewer-2> @<reviewer-3>`.

Defaulting to the same three people already trusted for `infra-core`/`production`
(`randyquaye`, `michaelelliot`, `porco-rosso-j`) is a reasonable starting point, but **confirm
this before implementing** — CODEOWNERS is a repo-wide velocity constraint (every `iac/**` PR
blocks on one of these specific people), which is a bigger commitment than an environment's
reviewer list and worth a quick gut-check rather than silently locking in.

Then: enable "Require review from Code Owners" on `next`'s branch protection rule (repo
Settings → Branches, or the branch-protection API) — the CODEOWNERS file does nothing on its own
until that's turned on.

Do **not** add `check`/`plan` as required status checks in the same pass — explicitly deferred
(see Decisions above).

## Execution checklist

1. Read `.github/workflows/upgrade-core.yml` and `iac/envs/core/oidc/main.tf` as the reference
   pattern before writing anything new.
2. Draft `github-actions-infra-staging` + `github-actions-infra-staging-plan` in
   `iac/envs/staging/main.tf` (new, additive module blocks).
3. `terraform fmt` + `validate` (no credentials needed for this part).
4. Real `terraform init`/`plan`/`apply` with the **shared account's** credentials (not prod's —
   see Account topology above) to actually create both roles. Expect several `AccessDenied`
   round-trips against the broad policy above; iterate live, same loop as core.
5. Set the two new secrets (placeholder first if sequencing before the roles exist, matching
   core's pattern) then update them with the real ARNs once applied.
6. Verify/extend the `staging` environment's deployment-branch policy to include `next`
   (additive).
7. Write `.github/workflows/upgrade-staging-infra.yml` per the design above.
8. Write `.github/CODEOWNERS` (after confirming the reviewer list) and enable "Require review
   from Code Owners" on `next`.
9. Write `.github/workflows/upgrade-prod-infra.yml` — `check` job (no creds) plus a gated
   `plan-and-apply` job with a required `plan_only` input, `workflow_dispatch`-only, pinned to
   `main`, reusing the existing admin role/secret/environment.
10. Open a draft PR, mark it ready, verify `check` + `plan` go green against staging exactly like
    the core work did (expect the plan role to hit the same OIDC-provider-lookup and
    self-role-read gaps core hit — apply the wildcard fix proactively per "New Terraform" above
    rather than rediscovering it).
11. Update `iac/README.md`, `iac/docs/ci-and-release-strategy.md`, and `DESIGN.md`'s workflow
    table once the shape is confirmed working — same doc discipline as the core-infra work.
12. Do **not** wire required status checks or attempt to further narrow staging's IAM policy in
    this pass — both are the explicitly deferred long-term follow-up.
