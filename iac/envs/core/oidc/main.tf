# GitHub Actions roles for "core" account-level infrastructure — iac/envs/core/dns
# today, more roots (logs, etc.) as they're added. Same AWS account as envs/prod (the
# zk.money zone lives there). Two roles, split by risk, same pattern as
# iac/envs/prod/admin-role.tf:
#   - github-actions-infra-core: AdministratorAccess (+ a no-op AllowAll permissions
#     boundary, same as prod's admin role), trust scoped to the infra-core GitHub
#     Environment (its own reviewer gate, independent of production's) — used for
#     apply. Deliberately broad rather than hand-enumerated: an enumerated policy can't
#     manage its own IAM role/policy (no self-granted iam:PutRolePolicy), so any change
#     to this file's IAM statements would need an out-of-band manual apply before CI
#     could catch up — that already happened once (the KmsManageDnssecKey read-action
#     fix). The human reviewer gate on the infra-core environment is the real control
#     here, not the policy shape.
#   - github-actions-infra-core-plan: ReadOnlyAccess, no environment gate — used for
#     plan — plus an inline Deny layer narrowing kms/secretsmanager/ssm reads to
#     core's own resources (there are none for secretsmanager/ssm, so those two are
#     denied outright). An explicit Deny in any attached policy always overrides an
#     Allow from another, so this composes safely with the managed policy rather than
#     needing to hand-enumerate ReadOnlyAccess's equivalent.

data "aws_caller_identity" "current" {}

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

# iac/envs/core/dns's own state, read here only to pull its real DNSSEC KMS key ARN —
# not knowable ahead of time from this root otherwise (AWS assigns the key ID; there's
# no way to construct the ARN from a name we chose). Plan already holds s3:GetObject on
# this exact key (StateObjects below), so this doesn't need any new grant to work.
data "terraform_remote_state" "dns" {
  backend = "s3"
  config = {
    bucket = "obsidion-tfstate"
    key    = "iac/dns/terraform.tfstate"
    region = "eu-west-2"
  }
}

# Permissions boundary for the apply role below — same no-op AllowAll shape as
# iac/envs/prod/admin-role.tf's admin_boundary. Not an actual ceiling; whatever
# guardrail requires broad roles to carry a boundary is satisfied without one.
resource "aws_iam_policy" "admin_boundary" {
  name        = "github-actions-infra-core-boundary"
  description = "Permissions boundary for the core-infra GitHub OIDC apply role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })
}

# Plan's policy: ReadOnlyAccess (module.oidc_plan below) plus this inline layer. Two
# unrelated jobs live in the same document because IAM has no separate "deny document"
# concept — it's just statements in a policy, Allow and Deny mixed:
#   - StateObjects/StateBucketList: an Allow ReadOnlyAccess doesn't cover — `terraform
#     plan` still takes the S3-native state lock (a conditional Put/Delete on the lock
#     object, not the real state content), which is a write call even on a read-only
#     run.
#   - The three Deny* statements: explicit Deny overrides any Allow from ReadOnlyAccess
#     (or any other attached policy), narrowing those three services to core's own
#     resources without hand-enumerating ReadOnlyAccess's equivalent grants.
data "aws_iam_policy_document" "core_infra_read" {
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

  # DescribeKey/GetKeyPolicy/GetKeyRotationStatus/GetPublicKey reveal key spec,
  # resource policy, rotation state, and public key material — real signal about a
  # key this role doesn't own. Scoped by NotResource to the core DNSSEC key (+ its
  # alias) rather than enumerating an allow-list, so this is the one carve-out.
  # ListAliases/ListKeys are deliberately left out of this statement's action set:
  # neither has resource-level ARN support at all (AWS always evaluates them against
  # "*"), so a NotResource-scoped Deny here would misfire and break Terraform's own
  # refresh of aws_kms_alias.dnssec. ListResourceTags/ListGrants are left global too
  # — tag/grant metadata, not key material or policy, same low-sensitivity call this
  # codebase already makes for other unscopable KMS list actions.
  statement {
    sid     = "DenyKmsReadOutsideCoreDnssecKey"
    effect  = "Deny"
    actions = ["kms:Describe*", "kms:Get*"]
    not_resources = [
      data.terraform_remote_state.dns.outputs.dnssec_kms_key_arn,
      "arn:aws:kms:us-east-1:${data.aws_caller_identity.current.account_id}:alias/dnssec/*",
    ]
  }

  # Neither iac/envs/core/dns nor iac/envs/core/oidc creates or references a Secrets
  # Manager secret — no "own resource" to except, so this is a full block.
  statement {
    sid    = "DenySecretsManagerRead"
    effect = "Deny"
    actions = [
      "secretsmanager:GetSecretValue",
      "secretsmanager:BatchGetSecretValue",
      "secretsmanager:DescribeSecret",
      "secretsmanager:ListSecrets",
      "secretsmanager:ListSecretVersionIds",
      "secretsmanager:GetResourcePolicy",
    ]
    resources = ["*"]
  }

  # Same reasoning as DenySecretsManagerRead — core touches no SSM parameter.
  statement {
    sid    = "DenySsmRead"
    effect = "Deny"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:GetParameterHistory",
      "ssm:DescribeParameters",
      "ssm:ListTagsForResource",
    ]
    resources = ["*"]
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

  permissions_boundary_arn = aws_iam_policy.admin_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}

module "oidc_plan" {
  source = "../../../modules/github-oidc-role"

  env       = "core"
  role_name = "github-actions-infra-core-plan"
  repo      = var.github_repo

  # Same subject as module.oidc's apply role — upgrade-core.yml's plan job now runs
  # in the `infra-core` environment too, so GitHub only ever stamps this token's sub
  # as environment:infra-core, regardless of the triggering event (pull_request,
  # pull_request_target, whatever). Trusting the plain "pull_request"/"refs/heads/next"
  # subjects from before this job carried an environment would have let any workflow
  # in this repo mint a token for this role without going through the reviewer gate —
  # this role and the apply role differ in what they can do once assumed, not in who's
  # allowed to assume them.
  allowed_refs = ["environment:infra-core"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  managed_policy_arns = ["arn:aws:iam::aws:policy/ReadOnlyAccess"]
  inline_policy_json  = data.aws_iam_policy_document.core_infra_read.json

  tags = { githubRepo = var.github_repo }
}
