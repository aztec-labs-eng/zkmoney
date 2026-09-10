# Merge-time apply identity: deploy-launch-campaign-infra.yml assumes this to `terraform apply`
# this root after a push to next. Staging only — prod stays operator-applied until its bring-up.
#
# AdministratorAccess, because an apply creates and destroys everything the root declares and the
# set changes with the code. Two things bound it instead of a policy: the trust accepts only the
# `launch-campaign-staging` GitHub environment, whose deployment branch policy is next-only, so no
# pull request and no other branch can reach it; and it lives in the campaign account, which holds
# nothing else. No permissions boundary — the app tier's is an AllowAll no-op, and copying a
# restriction that restricts nothing would only imply one exists.

locals {
  ci_apply_enabled = var.environment == "staging"
  ci_apply_subject = "repo:${var.github_repo}:environment:launch-campaign-${var.environment}"
}

resource "aws_iam_role" "ci_apply" {
  count = local.ci_apply_enabled ? 1 : 0
  name  = "launch-campaign-ci-apply-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = local.ci_oidc_provider_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = local.ci_apply_subject
        }
      }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ci_apply_admin" {
  count      = local.ci_apply_enabled ? 1 : 0
  role       = aws_iam_role.ci_apply[0].name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/AdministratorAccess"
}
