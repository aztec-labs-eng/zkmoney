locals {
  env = "dev"

  # Naming follows packages/backend/src/secrets/README.md:
  #   zk_money/<env>/<service>/<purpose>
  # Each service's `runtime` entry is a JSON bundle the loader unpacks into
  # process.env at startup. `compose/env` is the dev-tier-only bundle the
  # compose stack reads at `docker compose up` time (see
  # iac/modules/backend-compose/.env.example).
  secrets = {
    compose_env            = { service = "compose", purpose = "env", desc = "compose-time interpolation bundle (DB passwords, etc.)" }
    deploy_runtime         = { service = "deploy", purpose = "runtime", desc = "ADMIN_SECRET_KEY, L1_PRIVATE_KEY, L1_RPC_URL for contracts deploy" }
    bridge_relayer_runtime = { service = "bridge-relayer", purpose = "runtime", desc = "RELAYER_PRIVATE_KEY, L1_RPC_URL, AZTEC_NODE_URL" }
    fees_runtime           = { service = "fees", purpose = "runtime", desc = "SERVICE_AZTEC_PRIVATE_KEY, APP_ATTEST_SIGNING_KEY, L1_RPC_URL" }
    email_jwk_runtime      = { service = "email-registry-jwk", purpose = "runtime", desc = "ADMIN_SECRET_KEY for the JWK cron (post B.4 split)" }
    # No `email_registry_runtime` on dev: the only runtime secret it holds on
    # staging is DATABASE_URL, and the dev compose stack constructs that inline
    # from EMAIL_REGISTRY_DB_PASSWORD (which lives in compose_env). Re-add this
    # entry if/when email-registry HTTP starts calling loadSecretsIntoEnv() on
    # dev — it would 404 on zk_money/dev/email-registry/runtime today.
    ens_gateway_runtime = { service = "ens-gateway", purpose = "runtime", desc = "GATEWAY_SIGNER_PRIVATE_KEY, DEPLOYER_PRIVATE_KEY, L1_RPC_URL" }
  }
}

module "secrets" {
  for_each = local.secrets
  source   = "../../modules/service-secret"

  env         = local.env
  service     = each.value.service
  purpose     = each.value.purpose
  description = each.value.desc
}

# Inline policy: the OIDC role for dev needs SSM SendCommand on the
# compose host plus read on the dev secret prefix.
data "aws_iam_policy_document" "dev_deploy" {
  statement {
    actions = [
      "ssm:SendCommand",
      "ssm:GetCommandInvocation",
      "ssm:ListCommandInvocations",
    ]
    resources = [
      "arn:aws:ec2:${var.aws_region}:*:instance/${var.dev_instance_id}",
      "arn:aws:ssm:${var.aws_region}::document/AWS-RunShellScript",
      "arn:aws:ssm:${var.aws_region}:*:*",
    ]
  }

  statement {
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
    resources = ["arn:aws:secretsmanager:${var.aws_region}:*:secret:zk_money/dev/*"]
  }
}

module "oidc" {
  source = "../../modules/github-oidc-role"

  env                        = local.env
  repo                       = var.github_repo
  allowed_refs               = ["refs/heads/alpha", "refs/heads/main"]
  create_oidc_provider       = var.oidc_provider_arn == null
  existing_oidc_provider_arn = var.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.dev_deploy.json
}

output "oidc_role_arn" {
  description = "Paste this into GitHub Actions secret AWS_DEPLOY_ROLE_DEV."
  value       = module.oidc.role_arn
}

output "secret_arns" {
  value = { for k, m in module.secrets : k => m.arn }
}
