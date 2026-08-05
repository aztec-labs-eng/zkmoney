# GitHub Actions roles for "core" account-level infrastructure — iac/envs/core/dns
# today, more roots (logs, etc.) as they're added. Same AWS account as envs/prod (the
# zk.money zone lives there), but deliberately narrower than the prod admin role: no
# AdministratorAccess, and the only iam:* actions either policy grants are read-only —
# resolving the account's existing GitHub OIDC provider by URL, and reading back these
# two roles' own state (Terraform refreshes every resource in a state before planning,
# including the sibling role, regardless of which role is doing the planning) — nothing
# that manages roles or policies elsewhere in the account. Two roles, split by risk:
#   - github-actions-infra-core: read-write, trust scoped to the infra-core GitHub
#     Environment (its own reviewer gate, independent of production's) — used for apply.
#   - github-actions-infra-core-plan: read-only, no environment gate — used for plan.
#     See its own comment below for why removing the gate is safe there.

data "aws_caller_identity" "current" {}

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

locals {
  # Static names (module "oidc"/"oidc_plan" below set role_name explicitly), so these
  # can be built before either role exists — needed for SelfRoleRead in both policies.
  self_role_arns = [
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-infra-core",
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-infra-core-plan",
  ]
}

data "aws_iam_policy_document" "core_infra" {
  # Route 53 zone + records (iac/envs/core/dns). Most Route53 actions have no
  # resource-level ARN support at all, hence Resource "*" — that's an AWS API
  # limitation, not a deliberate broadening here.
  statement {
    sid = "Route53Zone"
    actions = [
      "route53:GetHostedZone",
      "route53:ListHostedZones",
      "route53:CreateHostedZone",
      "route53:DeleteHostedZone",
      "route53:UpdateHostedZoneComment",
      "route53:ChangeResourceRecordSets",
      "route53:ListResourceRecordSets",
      "route53:GetChange",
      "route53:ChangeTagsForResource",
      "route53:ListTagsForResource",
      "route53:CreateKeySigningKey",
      "route53:DeleteKeySigningKey",
      "route53:ActivateKeySigningKey",
      "route53:DeactivateKeySigningKey",
      "route53:GetDNSSEC",
      "route53:EnableHostedZoneDNSSEC",
      "route53:DisableHostedZoneDNSSEC",
    ]
    resources = ["*"]
  }

  # Route53 Domains: the DS-record-at-registrar resource in records.tf, currently
  # commented out pending the GoDaddy -> Route53 Domains transfer. Also global-only.
  statement {
    sid = "Route53Domains"
    actions = [
      "route53domains:GetDomainDetail",
      "route53domains:ListDomains",
      "route53domains:AssociateDelegationSignerToDomain",
      "route53domains:DisassociateDelegationSignerFromDomain",
    ]
    resources = ["*"]
  }

  # DNSSEC KMS key (us-east-1). CreateKey can't be resource-scoped — there's no
  # ARN for a key that doesn't exist yet — and this root is defined independently
  # of iac/envs/core/dns, so it has no reference to the real key's ARN to scope
  # the rest to either. A permissions boundary is the fallback if this needs
  # tightening later; for now Route53Zone/Route53Domains above and the state-object
  # scoping below are what actually bound what this role can do. Read actions
  # (Describe*/Get*/List*) are wildcarded rather than enumerated for the same reason
  # KmsReadDnssecKey below is: an enumerated list already missed
  # kms:GetKeyRotationStatus once, silently, until an apply run needed it.
  statement {
    sid = "KmsManageDnssecKey"
    actions = [
      "kms:CreateKey",
      "kms:PutKeyPolicy",
      "kms:TagResource",
      "kms:UntagResource",
      "kms:EnableKey",
      "kms:DisableKey",
      "kms:EnableKeyRotation",
      "kms:ScheduleKeyDeletion",
      "kms:CancelKeyDeletion",
      "kms:CreateAlias",
      "kms:DeleteAlias",
      "kms:UpdateAlias",
      "kms:Describe*",
      "kms:Get*",
      "kms:List*",
    ]
    resources = ["*"]
  }

  # Terraform state: the untiered account bucket, scoped to the keys the core roots
  # actually use (iac/dns/* is the pre-move key iac/envs/core/dns still writes to;
  # iac/envs/core/* covers this root and future ones like logs).
  statement {
    sid     = "StateObjects"
    actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [
      "arn:aws:s3:::obsidion-tfstate/iac/dns/*",
      "arn:aws:s3:::obsidion-tfstate/iac/envs/core/*",
    ]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate"]
  }

  # Both roles resolve the account's existing GitHub OIDC provider by URL (this root
  # never creates one — create_oidc_provider = false below) via
  # data.aws_iam_openid_connect_provider.github, which needs List to find it and Get
  # to read it. Read-only; neither call can create, modify, or delete anything IAM.
  statement {
    sid       = "OidcProviderLookup"
    actions   = ["iam:ListOpenIDConnectProviders", "iam:GetOpenIDConnectProvider"]
    resources = ["*"]
  }

  # Terraform refreshes both roles' state before every plan/apply on this root,
  # regardless of which role is running — see the header comment. Wildcarded
  # (Get*/List*) rather than enumerated: AWS's own read calls for a single IAM
  # role read (GetRole, GetRolePolicy, ListRolePolicies, ListRoleTags, ...) aren't
  # publicly documented as a fixed set and enumerating them was already wrong
  # three times in a row. Resource-scoped to exactly these two roles is what
  # keeps this from being "IAM read access to the whole account".
  statement {
    sid       = "SelfRoleRead"
    actions   = ["iam:Get*", "iam:List*"]
    resources = local.self_role_arns
  }
}

# Read-only counterpart for `terraform plan` (upgrade-core.yml's `plan` job). No
# Create/Put/Delete/Change/Tag/Enable/Disable/Schedule anywhere — plan only needs to
# read the real resources to compute a diff, so a malicious or buggy PR diff can at
# most read Route53/KMS config through this role, never mutate it. That's also why
# the plan job carries no environment gate: the worst case is information disclosure,
# not an unreviewed change landing in the account.
data "aws_iam_policy_document" "core_infra_read" {
  statement {
    sid = "Route53ZoneRead"
    actions = [
      "route53:GetHostedZone",
      "route53:ListHostedZones",
      "route53:ListResourceRecordSets",
      "route53:ListTagsForResource",
      "route53:GetDNSSEC",
    ]
    resources = ["*"]
  }

  statement {
    sid = "Route53DomainsRead"
    actions = [
      "route53domains:GetDomainDetail",
      "route53domains:ListDomains",
    ]
    resources = ["*"]
  }

  statement {
    # Wildcarded, not enumerated: the exact-action approach already burned
    # SelfRoleRead three times in a row before switching (see its comment
    # below) — this statement missed kms:GetKeyRotationStatus the same way,
    # silently, because a `| tee` exit-code bug in upgrade-core.yml's plan
    # job masked the failure until that got fixed. Resource is already "*"
    # (see KmsManageDnssecKey above), so widening the action set changes
    # nothing about what this role can reach, only what it can read about it.
    sid       = "KmsReadDnssecKey"
    actions   = ["kms:Describe*", "kms:Get*", "kms:List*"]
    resources = ["*"]
  }

  # Same state-object access as the apply role below. `terraform plan` still takes
  # the S3-native state lock (a conditional Put/Delete on the lock object, not the
  # real state content) and reads the state to compute its diff — this isn't a
  # broadening of what plan can mutate in the account, just Terraform's own
  # locking mechanics.
  statement {
    sid     = "StateObjects"
    actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [
      "arn:aws:s3:::obsidion-tfstate/iac/dns/*",
      "arn:aws:s3:::obsidion-tfstate/iac/envs/core/*",
    ]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate"]
  }

  # See OidcProviderLookup / SelfRoleRead above — same reasoning, needed here too.
  statement {
    sid       = "OidcProviderLookup"
    actions   = ["iam:ListOpenIDConnectProviders", "iam:GetOpenIDConnectProvider"]
    resources = ["*"]
  }

  statement {
    sid       = "SelfRoleRead"
    actions   = ["iam:Get*", "iam:List*"]
    resources = local.self_role_arns
  }
}

locals {
  oidc_provider_arn = var.oidc_provider_arn != null ? var.oidc_provider_arn : data.aws_iam_openid_connect_provider.github[0].arn
}

module "oidc" {
  source = "../../../modules/github-oidc-role"

  env       = "core"
  role_name = "github-actions-infra-core"
  repo      = var.github_repo

  allowed_refs = ["environment:infra-core"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.core_infra.json

  tags = { githubRepo = var.github_repo }
}

module "oidc_plan" {
  source = "../../../modules/github-oidc-role"

  env       = "core"
  role_name = "github-actions-infra-core-plan"
  repo      = var.github_repo

  # Two subjects, both already at write-level trust before this role is ever
  # touched, which is why neither needs an environment gate on top:
  #  - "pull_request": same-repo-branch PR runs. Fork PRs can't mint a usable OIDC
  #    token under a plain `pull_request` trigger at all — GitHub downgrades their
  #    token permissions — so this subject alone can never be reached by a fork.
  #  - "refs/heads/next": the merge-run context upgrade-core.yml's label-gated
  #    `pull_request_target` path uses to let a maintainer explicitly opt a fork
  #    PR's diff into a plan (see upgrade-core.yml's `core-infra` label gate).
  #    Verify this subject shape against a real run before relying on it — GitHub's
  #    exact `sub` claim for `pull_request_target` wasn't confirmed against a live
  #    token here.
  allowed_refs = ["pull_request", "refs/heads/next"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.core_infra_read.json

  tags = { githubRepo = var.github_repo }
}
