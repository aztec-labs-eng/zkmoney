# CI deploy identity: GitHub Actions assumes a per-env role via OIDC to push new Lambda code
# (deploy-launch-campaign.yml's deploy-backend-dev / deploy-backend-staging jobs). Code-only on
# purpose: the role can update and invoke the two functions and nothing else, so CI never touches
# Terraform state; infra changes stay operator-applied through tf.sh. Both subjects are the
# default-branch ref: staging's job runs on pushes to next, and dev's runs off a workflow_run
# (CI — Vercel Pages completion), whose token also carries the default branch as its ref — only
# workflow definitions merged to next can assume either role; the launch-campaign-deploy-dev
# label gates the dev job. Prod has no role.

locals {
  ci_deploy_enabled = contains(["dev", "staging"], var.environment)
  ci_deploy_subjects = {
    dev     = "repo:${var.github_repo}:ref:refs/heads/next"
    staging = "repo:${var.github_repo}:ref:refs/heads/next"
  }
  # One provider per URL per account: the dev account gets it created here; the staging account
  # already carries one (iac/accounts/staging), looked up instead.
  manage_ci_oidc_provider = var.environment == "dev"
}

data "aws_iam_openid_connect_provider" "github" {
  count = local.ci_deploy_enabled && !local.manage_ci_oidc_provider ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

resource "aws_iam_openid_connect_provider" "github" {
  count          = local.ci_deploy_enabled && local.manage_ci_oidc_provider ? 1 : 0
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
  # AWS pins GitHub's provider by root CA and ignores this, but the API requires a value.
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

locals {
  ci_oidc_provider_arn = local.ci_deploy_enabled ? (
    local.manage_ci_oidc_provider ? aws_iam_openid_connect_provider.github[0].arn : data.aws_iam_openid_connect_provider.github[0].arn
  ) : null
}

resource "aws_iam_role" "ci_deploy" {
  count = local.ci_deploy_enabled ? 1 : 0
  name  = "launch-campaign-ci-deploy-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = local.ci_oidc_provider_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = local.ci_deploy_subjects[var.environment]
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "ci_deploy" {
  count = local.ci_deploy_enabled ? 1 : 0
  name  = "lambda-code-deploy"
  role  = aws_iam_role.ci_deploy[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # Update both functions' code and wait on the rollout (the waiter reads config).
        Effect = "Allow"
        Action = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
        Resource = [
          local.api_function_arn,
          aws_lambda_function.push_worker.arn,
        ]
      },
      {
        # The post-deploy migrate invoke task (lcw.db-migrate).
        Effect   = "Allow"
        Action   = "lambda:InvokeFunction"
        Resource = local.api_function_arn
      },
    ]
  })
}
