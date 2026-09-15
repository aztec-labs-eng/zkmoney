locals {
  name_ops_function_name = "obsidion-prod-name-ops"
  name_ops_function_arn = join("", [
    "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:",
    local.name_ops_function_name,
  ])
}

data "aws_iam_policy_document" "name_ops" {
  statement {
    actions = [
      "lambda:GetFunctionConfiguration",
      "lambda:UpdateFunctionCode",
      "lambda:InvokeFunction",
    ]
    resources = [
      local.name_ops_function_arn,
      "${local.name_ops_function_arn}:*",
    ]
  }
}

module "name_ops" {
  source = "../../modules/lib/github-oidc-role"

  env       = "name-ops-production"
  role_name = "github-actions-name-ops-prod"
  repo      = var.github_repo

  allowed_refs = ["environment:name-ops-production"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.name_ops.json

  tags = { githubRepo = var.github_repo, component = "name-ops", env = "prod" }
}
