# The prod admin role: every credentialed prod job — the one-button tier deploy
# (deploy-new-version.yml), the web-wallet publish (deploy-web-wallet.yml), and the campaign's
# deploys. Those jobs reach prod only from a `v<semver>` tag, and the Block Manual Release Tags
# ruleset lets only the deployer App create one; that App token is pushed by release-prod.yml's
# release job, behind `release-production`'s required reviewers. The one exception is the maintenance-page
# swap (web-wallet-maintenance.yml), which runs from any ref behind `maintenance-production`'s reviewers.
#
# The subject is the environment, not the ref: a bare `refs/tags/v*` subject would let any
# tag-push job that omits `environment:` assume this role.

# Not an actual ceiling — a no-op AllowAll boundary matching the staging admin role's, pending a
# real restriction.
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

  # The campaign's canonical deploys run in their own environment — its variables are the campaign
  # front end's build inputs — but under this same identity, one admin role per tier. Both
  # environments admit the `v*` tag only. `maintenance-production` runs web-wallet-maintenance.yml
  # from any ref, behind its own required reviewers.
  allowed_refs = [
    "environment:production",
    "environment:launch-campaign-production",
    "environment:maintenance-production",
  ]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.deploy_admin_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  # env pinned for the same reason as the boundary's.
  tags = { githubRepo = var.github_repo, env = "prod" }
}

output "deploy_oidc_role_arn" {
  description = "Prod admin deploy role ARN. Set as AWS_DEPLOY_ROLE_PROD (used by deploy-new-version.yml and deploy-web-wallet.yml) — unchanged by the relocation."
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
