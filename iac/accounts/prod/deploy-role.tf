# The prod app-deploy admin role, relocated from the old iac/envs/prod/app root so all of the
# account's IAM lives here (mirroring staging, whose roles are all in accounts/nonprod). The
# import blocks below adopt the live resources — the role was state-rm'd from the app root, never
# destroyed. Delete them after the adopting apply.
#
# GitHub stamps the production-environment OIDC subject only after required-reviewer approval — a
# bare `refs/tags/v*` subject would let any tag-push job that omits `environment:` assume this role.

# Not an actual ceiling — a no-op AllowAll boundary that satisfies whatever guardrail requires
# broad roles to carry one (same shape as aws_iam_policy.admin_boundary in oidc_roles.tf; the TF
# address differs from the old root's `admin_boundary` only to dodge that collision).
resource "aws_iam_policy" "deploy_admin_boundary" {
  name        = "github-actions-admin-prod-boundary"
  description = "Permissions boundary for the prod GitHub OIDC admin role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })

  # Created under the app root's default_tags (env=prod); pinned so adoption is a pure import.
  # env=prod is also the truthful tag — this role gates prod deploys, not infra-core.
  tags = { env = "prod" }
}

module "deploy_oidc" {
  source = "../../modules/lib/github-oidc-role"

  env       = "prod"
  role_name = "github-actions-admin-prod"
  repo      = var.github_repo

  allowed_refs = ["environment:production"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.deploy_admin_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  # env pinned for the same reason as the boundary's.
  tags = { githubRepo = var.github_repo, env = "prod" }
}

output "deploy_oidc_role_arn" {
  description = "Prod admin deploy role ARN. Set as AWS_DEPLOY_ROLE_PROD (used by deploy-backend-prod.yml and deploy-infra.yml's apply-prod-app) — unchanged by the relocation."
  value       = module.deploy_oidc.role_arn
}

# ─── One-shot adoption ───────────────────────────────────────────────────────
# The relocation's second leg (the first was `terraform state rm` in the old root). Expected
# adopting plan: 3 to import, 0 to add/change/destroy. Delete these blocks once it has applied.

import {
  to = aws_iam_policy.deploy_admin_boundary
  id = "arn:aws:iam::478111025638:policy/github-actions-admin-prod-boundary"
}

import {
  to = module.deploy_oidc.aws_iam_role.this
  id = "github-actions-admin-prod"
}

import {
  to = module.deploy_oidc.aws_iam_role_policy_attachment.managed["arn:aws:iam::aws:policy/AdministratorAccess"]
  id = "github-actions-admin-prod/arn:aws:iam::aws:policy/AdministratorAccess"
}
