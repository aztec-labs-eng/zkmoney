locals {
  push_every_minutes = 20
}

# Keep APNs credentials outside the API task's secret bundle.
module "push_sender" {
  count  = var.enable_push_sender ? 1 : 0
  source = "../lib/lambda-function"

  name                 = "${local.name_prefix}-push-sender"
  zip_path             = var.push_sender_lambda_zip_path
  runtime              = "nodejs24.x"
  handler              = "index.handler"
  timeout_seconds      = 300
  reserved_concurrency = 1
  subnet_ids           = local.core.private_subnet_ids
  security_group_ids   = [aws_security_group.push_sender[0].id]
  runtime_secret_arns  = [module.secrets["push-sender"].arn_pattern, module.secrets["push-sender"].path_arn]

  env = merge({
    OBSIDION_TIER           = var.env
    OBSIDION_SECRETS_SOURCE = "aws"
    PUSH_EVERY_MINUTES      = tostring(local.push_every_minutes)
  }, var.deployment == null ? {} : { OBSIDION_SECRETS_PREFIX = local.ssm_prefix })
}

resource "aws_security_group" "push_sender" {
  count       = var.enable_push_sender ? 1 : 0
  name        = "${local.name_prefix}-push-sender"
  description = "Push sender outbound access"
  vpc_id      = local.core.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "push_sender_https" {
  count             = var.enable_push_sender ? 1 : 0
  security_group_id = aws_security_group.push_sender[0].id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  description       = "APNs and SSM through NAT"
}

resource "aws_vpc_security_group_egress_rule" "push_sender_database" {
  count                        = var.enable_push_sender ? 1 : 0
  security_group_id            = aws_security_group.push_sender[0].id
  referenced_security_group_id = local.core.rds_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "rds_ingress_from_push_sender" {
  count                        = var.enable_push_sender ? 1 : 0
  security_group_id            = local.core.rds_security_group_id
  referenced_security_group_id = aws_security_group.push_sender[0].id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_cloudwatch_event_rule" "push_sender" {
  count               = var.enable_push_sender ? 1 : 0
  name                = "${local.name_prefix}-push-sender"
  schedule_expression = "rate(${local.push_every_minutes} minutes)"
  state               = var.push_sender_schedule_enabled ? "ENABLED" : "DISABLED"
}

resource "aws_cloudwatch_event_target" "push_sender" {
  count     = var.enable_push_sender ? 1 : 0
  rule      = aws_cloudwatch_event_rule.push_sender[0].name
  target_id = "push-sender"
  arn       = module.push_sender[0].function_arn

  retry_policy {
    maximum_retry_attempts = 0
  }
}

resource "aws_lambda_permission" "push_sender_events" {
  count         = var.enable_push_sender ? 1 : 0
  statement_id  = "events-invoke"
  action        = "lambda:InvokeFunction"
  function_name = module.push_sender[0].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.push_sender[0].arn
}

resource "aws_lambda_function_event_invoke_config" "push_sender" {
  count                  = var.enable_push_sender ? 1 : 0
  function_name          = module.push_sender[0].function_name
  maximum_retry_attempts = 0
}
