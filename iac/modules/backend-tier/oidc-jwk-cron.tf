# oidc-jwk-cron — hourly worker keeping the on-chain OidcKeyRegistry stocked
# with the providers' current JWKS. Holds ADMIN_SECRET_KEY (registry operator);
# no HTTP surface, no database.

# Change-gate state: last-written key-set fingerprints, app-created and app-mutated. Lives outside
# /obsidion/<env>/<service>/ so the secrets loader and validate-secrets.sh manifest never see it.
locals {
  oidc_jwk_cron_state_param = "/obsidion/${var.env}/state/oidc-jwk-cron/jwks"

  # The cron boots from a profile document, so a tier that runs it needs the store that serves one.
  # Empty when the store is off, which the precondition below rejects before anything applies.
  config_profile_url = var.enable_config_service ? "${module.config_service[0].profiles_base_url}${var.config_profile_id}.json" : ""
}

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

  track_deployed_image = var.oidc_jwk_cron_track_deployed_image
  command              = ["node", "--import", "tsx", "jwk-cron.ts"]

  # Hourly on the hour, UTC.
  schedule_expression = "cron(0 * * * ? *)"

  # The cron reads CONFIG_PROFILE_URL. ADDRESS_REGISTRY_URL is carried alongside it because this
  # file applies on merge while whatever image is deployed keeps running, so an image that predates
  # the profile must still find the variable it reads. Retire it once no such image can be live.
  env = {
    NETWORK                    = var.l2_network
    OBSIDION_SECRETS_SOURCE    = "aws"
    OBSIDION_TIER              = var.env
    AWS_REGION                 = var.aws_region
    ADDRESS_REGISTRY_URL       = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    CONFIG_PROFILE_URL         = local.config_profile_url
    CONFIG_EXPECTED_PROFILE_ID = var.config_expected_profile_id
    ONE_SHOT                   = "true"
    JWKS_STATE_PARAM           = local.oidc_jwk_cron_state_param
  }

  # ADMIN_SECRET_KEY + FPC_PASSWORD come from the common bundle.
  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["oidc-jwk-cron"].arn_pattern, module.secrets["oidc-jwk-cron"].path_arn]

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}

data "aws_iam_policy_document" "oidc_jwk_cron_state" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  statement {
    actions   = ["ssm:GetParameter", "ssm:PutParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}:*:parameter${local.oidc_jwk_cron_state_param}"]
  }
}

resource "aws_iam_role_policy" "oidc_jwk_cron_state" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  name   = "jwks-state-param"
  role   = module.oidc_jwk_cron[0].task_role_name
  policy = data.aws_iam_policy_document.oidc_jwk_cron_state[0].json

  # This resource exists exactly when the cron does, so it carries the cron's own input contract.
  # A `check` block would only warn, and a warning still applies a task that cannot boot.
  lifecycle {
    precondition {
      condition     = var.enable_config_service
      error_message = "enable_oidc_jwk_cron requires enable_config_service: the cron reads its node URL and contract addresses from a config profile served by that store."
    }
  }
}
