# ─────────────────────────────────────────────────────────────────────────────
# DEFERRED (2026-07-14): the email-registry JWK cron is NOT part of the initial
# prod launch and is commented out below. account-service is the only service
# that ships first. To turn it back on, see the runbook's "Re-enabling deferred
# services" section (iac/docs/prod-deploy-runbook.md) — reversal is uncomment +
# re-add the secrets.tf / rds-bootstrap.sh / seed-prod-secrets.sh /
# deploy-backend-prod.yml lines it lists, then re-bootstrap the email-registry DB.
# ─────────────────────────────────────────────────────────────────────────────

/*
# email-registry.tf — the JWK cron that maintains the OidcKeyRegistry contract.
# Rides on core.tf's foundation. DATABASE_URL is bootstrapped out-of-band
# (core.tf bastion / rds-bootstrap.sh), not by Terraform.
#
# There is no HTTP service: its routes had no callers on any tier, clients read
# OidcKeyRegistry on-chain, and it was deleted from staging + dev rather than
# carried into prod. Outbound email is not built either — the Mailgun
# async-delivery path (sqs-fifo-queue / lambda-sqs-consumer) is wired to nothing
# repo-wide. Either would be a net-new build.

variable "email_registry_image_tag" {
  description = "Container tag for the email-registry image, run by the JWK cron. CI sets it to the commit SHA."
  type        = string
  default     = "latest"
}

# Hourly cron: pushes Google's + Apple's current JWK sets into the
# OidcKeyRegistry contract. Reads DATABASE_URL from the email-registry bundle +
# ADMIN_SECRET_KEY from /common/. No ALB.
module "email_registry_jwk_cron" {
  source = "../../modules/eventbridge-cron-task"

  name        = "email-registry-jwk-cron"
  name_prefix = local.name_prefix

  cpu    = 512
  memory = 2048

  image                = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"
  track_deployed_image = true
  command              = ["node", "--import", "tsx", "jwk-cron.ts"]
  schedule_expression  = "cron(0 * * * ? *)" # hourly, on the hour, UTC

  env = {
    NETWORK                 = "mainnet"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    ONE_SHOT                = "true"
  }

  runtime_secret_arns = [
    module.secrets["common"].arn_pattern, module.secrets["common"].path_arn,
    module.secrets["email-registry"].arn_pattern, module.secrets["email-registry"].path_arn,
  ]

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}

*/
