# CI deploy identity: GitHub Actions assumes a per-env role via OIDC to push new Lambda code
# (deploy-launch-campaign.yml's deploy-backend-dev / deploy-backend-staging jobs) and to publish the
# front-end bundle (publish-launch-campaign-frontend.yml). Code-only on purpose: the role can update
# and invoke the two functions, write the front-end bucket, invalidate its distribution and read the
# SSM facts, nothing else, so CI never touches Terraform state; infra changes stay operator-applied
# through tf.sh. Two subjects per role: the
# default-branch ref for the backend jobs (staging's runs on pushes to next, dev's off a
# workflow_run whose token also carries the default branch as its ref), and the GitHub environment
# `launch-campaign-<env>` for the front-end publish job, which runs inside that environment (an
# environment replaces the ref in the OIDC subject; the environment's own branch policy is `next`).
# Only workflow definitions merged to next can assume either role. The dev role is currently
# unused by CI (the auto dev-tier label path was retired); staging's job runs on pushes to next.
# Prod has no role.

locals {
  ci_deploy_enabled = contains(["dev", "staging"], var.environment)
  ci_deploy_subjects = [
    "repo:${var.github_repo}:ref:refs/heads/next",
    "repo:${var.github_repo}:environment:launch-campaign-${var.environment}",
  ]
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
          "token.actions.githubusercontent.com:sub" = local.ci_deploy_subjects
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "ci_deploy" {
  count = local.ci_deploy_enabled ? 1 : 0
  name  = "code-deploy"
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
      {
        # publish-frontend.ts: the bundle into the front-end bucket. No delete: older hashed assets
        # stay for viewers on a cached index.html and for rollback.
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.frontend.arn
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:GetObject"]
        Resource = "${aws_s3_bucket.frontend.arn}/*"
      },
      {
        # The invalidation that makes a new index.html visible, and the wait on it.
        Effect   = "Allow"
        Action   = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
        Resource = aws_cloudfront_distribution.frontend.arn
      },
      {
        # The facts the script resolves the bucket and distribution from (frontend.tf).
        Effect   = "Allow"
        Action   = ["ssm:GetParameter", "ssm:GetParameters"]
        Resource = "arn:aws:ssm:${local.region}:${data.aws_caller_identity.current.account_id}:parameter/launch-campaign/${var.environment}/facts/*"
      },
    ]
  })
}
