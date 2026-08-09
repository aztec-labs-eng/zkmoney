# oidc-jwk-cron — hourly worker keeping the on-chain OidcKeyRegistry stocked
# with the providers' current JWKS. Holds ADMIN_SECRET_KEY (registry operator);
# no HTTP surface, no database.

module "oidc_jwk_cron" {
  count  = var.enable_oidc_jwk_cron ? 1 : 0
  source = "../lib/eventbridge-cron-task"

  name        = "oidc-jwk-cron"
  name_prefix = local.name_prefix

  # SDK-loading service: tsx + @obsidion/sdk + artifacts need ~2GiB at boot;
  # the 256/512 module defaults OOM-kill esbuild. Don't shrink below 2048.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:oidc-jwk-cron-${var.oidc_jwk_cron_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
  # bootstrap-only. Flip false only when recreating the tier from scratch.
  track_deployed_image = true
  command              = ["node", "--import", "tsx", "jwk-cron.ts"]

  # Hourly on the hour, UTC.
  schedule_expression = "cron(0 * * * ? *)"

  env = {
    NETWORK                 = var.l2_network
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = var.env
    AWS_REGION              = var.aws_region
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    ONE_SHOT                = "true"
  }

  # ADMIN_SECRET_KEY + FPC_PASSWORD come from the common bundle; the service
  # bundle exists for the path grant should service-specific keys be added.
  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["oidc-jwk-cron"].arn_pattern, module.secrets["oidc-jwk-cron"].path_arn]

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}
