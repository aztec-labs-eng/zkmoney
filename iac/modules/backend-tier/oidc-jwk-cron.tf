# oidc-jwk-cron — hourly worker keeping the on-chain OidcKeyRegistry stocked
# with the providers' current JWKS. Holds ADMIN_SECRET_KEY (registry operator);
# no HTTP surface, no database.
#
# Deployed as a container-image Lambda: the zip package limit is an order of magnitude under the
# SDK workspace the worker loads, so the image built for it is the package.

data "aws_caller_identity" "current" {}

# Change-gate state: last-written key-set fingerprints, app-created and app-mutated. Lives outside
# /obsidion/<env>/<service>/ so the secrets loader and validate-secrets.sh manifest never see it.
locals {
  oidc_jwk_cron_state_param = "/obsidion/${var.env}/state/oidc-jwk-cron/jwks"
  oidc_jwk_cron_name        = "${local.name_prefix}-oidc-jwk-cron"
}

# Egress only. The worker reaches the Aztec node, the OIDC providers, the address registry and SSM;
# nothing reaches it, so it gets its own group rather than the ALB-facing task one.
resource "aws_security_group" "oidc_jwk_cron" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  name_prefix = "${local.oidc_jwk_cron_name}-"
  description = "oidc-jwk-cron Lambda ENIs"
  vpc_id      = module.core.vpc_id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${local.oidc_jwk_cron_name}-sg" }

  lifecycle { create_before_destroy = true }
}

module "oidc_jwk_cron" {
  count  = var.enable_oidc_jwk_cron ? 1 : 0
  source = "../lib/lambda-function"

  name = local.oidc_jwk_cron_name

  # CI roll jobs own the image after the first apply (the module ignores image_uri), so this tag
  # only has to resolve on a cold bring-up.
  image_uri = "${module.ecr.url}:oidc-jwk-cron-${var.oidc_jwk_cron_image_tag}"

  # 2048 is the floor the tsx + @obsidion/sdk boot fits in. Above it Lambda also allocates more
  # vCPU than the 0.5 the Fargate task had, which is what a proving run spends its time on.
  memory_mb = 3008

  # A rotation proves and sends one tx per changed issuer, behind a boot retry that can spend ~5 min
  # riding out a node outage. Hitting the ceiling is safe: the change gate saves fingerprints only
  # after the writes land, so the next hour retries.
  timeout_seconds = 900

  # PXE opens an LMDB store at boot and only /tmp is writable.
  ephemeral_storage_mb = 2048

  # Two syncs at once would send competing txs from the one admin account.
  reserved_concurrency = 1

  # AWS_REGION is a reserved Lambda variable — the runtime supplies it, and setting it is rejected.
  env = {
    NETWORK                 = var.l2_network
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = var.env
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    JWKS_STATE_PARAM        = local.oidc_jwk_cron_state_param
  }

  # ADMIN_SECRET_KEY + FPC_PASSWORD come from the common bundle.
  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["oidc-jwk-cron"].arn_pattern, module.secrets["oidc-jwk-cron"].path_arn]

  subnet_ids         = module.core.private_subnet_ids
  security_group_ids = [aws_security_group.oidc_jwk_cron[0].id]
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
  role   = module.oidc_jwk_cron[0].role_name
  policy = data.aws_iam_policy_document.oidc_jwk_cron_state[0].json
}

# A Scheduler target invokes asynchronously, and async Lambda retries a failed invocation twice by
# default. Each retry re-proves and re-sends what already landed, so failure waits for the next
# tick instead — the same durable path the schedule's own retry_policy relies on.
resource "aws_lambda_function_event_invoke_config" "oidc_jwk_cron" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  function_name          = module.oidc_jwk_cron[0].function_name
  maximum_retry_attempts = 0
}

# ─── EventBridge Scheduler ───────────────────────────────────────────────────

data "aws_iam_policy_document" "oidc_jwk_cron_scheduler_assume" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    # Confused-deputy guard: only this AWS account can use the role.
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

# `-invoke`, not `-scheduler`: the ECS task this replaced held that name, and terraform gives no
# ordering between destroying a removed resource and creating an unrelated one with the same name.
resource "aws_iam_role" "oidc_jwk_cron_scheduler" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  name               = "${local.oidc_jwk_cron_name}-invoke"
  assume_role_policy = data.aws_iam_policy_document.oidc_jwk_cron_scheduler_assume[0].json
}

data "aws_iam_policy_document" "oidc_jwk_cron_scheduler" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  statement {
    actions = ["lambda:InvokeFunction"]
    resources = [
      module.oidc_jwk_cron[0].function_arn,
      "${module.oidc_jwk_cron[0].function_arn}:*",
    ]
  }
}

resource "aws_iam_role_policy" "oidc_jwk_cron_scheduler" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  name   = "invoke"
  role   = aws_iam_role.oidc_jwk_cron_scheduler[0].id
  policy = data.aws_iam_policy_document.oidc_jwk_cron_scheduler[0].json
}

resource "aws_scheduler_schedule" "oidc_jwk_cron" {
  count = var.enable_oidc_jwk_cron ? 1 : 0

  # Suffixed for the same reason as the role above, and because the bare name is now the function's.
  name                         = "${local.oidc_jwk_cron_name}-schedule"
  schedule_expression          = "cron(0 * * * ? *)"
  schedule_expression_timezone = "UTC"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = module.oidc_jwk_cron[0].function_arn
    role_arn = aws_iam_role.oidc_jwk_cron_scheduler[0].arn

    # If the upstream call fails, don't retry — next-tick retry is the durable path.
    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 60
    }
  }
}
