variable "facts_worker_enabled" {
  description = "Null provisions the facts worker on staging/prod only. Dev requires explicit opt-in and staging SSM settings in its account."
  type        = bool
  default     = null
}

variable "facts_schedule_enabled" {
  description = "Enable only after worker deployment, migrations, and a successful dry-run readiness check. False pauses forwarding. Adoption carries the live state unless set explicitly."
  type        = bool
  default     = false
  nullable    = false
}

variable "facts_absence_alarm_enabled" {
  description = "Retain missing-success detection while a previously activated schedule is paused. Rollout preserves this across failures."
  type        = bool
  default     = false
  nullable    = false
}

variable "facts_ssm_region" {
  description = "Region containing this account's /obsidion/<staging|prod>/zkmoney-api PostHog parameters."
  type        = string
  default     = "eu-west-2"
  nullable    = false
}

variable "facts_alarm_actions" {
  description = "SNS topic ARNs for facts-job alarms. Empty provisions detection without notifications; verify subscriptions before relying on delivery."
  type        = list(string)
  default     = []
  nullable    = false
}

variable "facts_schedule_name" {
  description = "Existing schedule name to adopt. Null uses the worker name."
  type        = string
  default     = null
}

variable "facts_schedule_group" {
  description = "Group of the adopted schedule. Null uses the worker name; any other group stays unmanaged."
  type        = string
  default     = null
}

locals {
  facts_schedule_name = coalesce(var.facts_schedule_name, local.facts_function_name)
  facts_group_name    = coalesce(var.facts_schedule_group, local.facts_function_name)
  facts_group_managed = local.facts_group_name == local.facts_function_name
  facts_group_arn     = "arn:aws:scheduler:${local.region}:${data.aws_caller_identity.current.account_id}:schedule-group/${local.facts_group_name}"
  facts_enabled       = coalesce(var.facts_worker_enabled, var.environment != "dev")
  facts_function_name = "launch-campaign-facts-${var.environment}"
  facts_function_arn  = "arn:aws:lambda:${local.region}:${data.aws_caller_identity.current.account_id}:function:${local.facts_function_name}"
  facts_lambda_zip    = "${path.module}/../../packages/launch-campaign-web/dist-lambda/facts-lambda.zip"
  facts_ssm_tier      = var.environment == "prod" ? "prod" : "staging"
  facts_posthog_key   = var.environment == "prod" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  facts_parameter_arns = [for name in ["${local.facts_posthog_key}_API_KEY", "${local.facts_posthog_key}_HOST", "${local.facts_posthog_key}_PROJECT_ID", "POSTHOG_HOST"] :
    "arn:aws:ssm:${var.facts_ssm_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/${local.facts_ssm_tier}/zkmoney-api/${name}"
  ]
}

resource "aws_cloudwatch_log_group" "facts" {
  count             = local.facts_enabled ? 1 : 0
  name              = "/aws/lambda/${local.facts_function_name}"
  retention_in_days = 30
}

resource "aws_sqs_queue" "facts_failure" {
  for_each                  = local.facts_enabled ? toset(["delivery", "execution"]) : toset([])
  name                      = "${local.facts_function_name}-${each.key}-failures"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_iam_role" "facts" {
  count = local.facts_enabled ? 1 : 0
  name  = local.facts_function_name
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "facts" {
  count = local.facts_enabled ? 1 : 0
  name  = "facts-runtime"
  role  = aws_iam_role.facts[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Effect   = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.facts[0].arn}:*"
      },
      {
        Effect   = "Allow", Action = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.api.arn
      },
      {
        Effect   = "Allow", Action = "ssm:GetParameters"
        Resource = local.facts_parameter_arns
      },
      {
        Effect   = "Allow", Action = "kms:Decrypt"
        Resource = "arn:aws:kms:${var.facts_ssm_region}:${data.aws_caller_identity.current.account_id}:key/*"
        Condition = {
          StringEquals = {
            "kms:ViaService"                      = "ssm.${var.facts_ssm_region}.amazonaws.com"
            "kms:CallerAccount"                   = data.aws_caller_identity.current.account_id
            "kms:EncryptionContext:PARAMETER_ARN" = local.facts_parameter_arns
          }
        }
      },
      {
        Effect   = "Allow", Action = "sqs:SendMessage"
        Resource = aws_sqs_queue.facts_failure["execution"].arn
      },
      ], local.rds_proxy_enabled ? [{
        Effect   = "Allow", Action = "rds-db:connect"
        Resource = "arn:${data.aws_partition.current.partition}:rds-db:${local.region}:${data.aws_caller_identity.current.account_id}:dbuser:${local.db_proxy_resource_id}/${local.db_application_user}"
    }] : [])
  })
}

resource "aws_iam_role_policy_attachment" "facts_vpc" {
  count      = local.facts_enabled && local.rds_enabled ? 1 : 0
  role       = aws_iam_role.facts[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

resource "aws_lambda_function" "facts" {
  count                          = local.facts_enabled ? 1 : 0
  function_name                  = local.facts_function_name
  role                           = aws_iam_role.facts[0].arn
  runtime                        = "nodejs22.x"
  handler                        = "index.handler"
  filename                       = local.facts_lambda_zip
  source_code_hash               = filebase64sha256(local.facts_lambda_zip)
  timeout                        = 300
  memory_size                    = 1024
  reserved_concurrent_executions = 1

  logging_config {
    log_format = "Text"
  }

  environment {
    variables = merge({
      CAMPAIGN_ENV             = var.environment
      CAMPAIGN_SECRETS_ARN     = aws_secretsmanager_secret.api.arn
      FACTS_SSM_REGION         = var.facts_ssm_region
      DATABASE_CONNECTION_MODE = local.database_connection_mode
      NODE_EXTRA_CA_CERTS      = "/var/runtime/ca-cert.pem"
      }, local.rds_proxy_enabled ? {
      DATABASE_APPLICATION_NAME = local.facts_function_name
      DATABASE_PROXY_AWS_REGION = local.region
      DATABASE_PROXY_DATABASE   = aws_db_instance.campaign[0].db_name
      DATABASE_PROXY_HOST       = aws_db_proxy.campaign[0].endpoint
      DATABASE_PROXY_PORT       = tostring(aws_db_instance.campaign[0].port)
      DATABASE_PROXY_USER       = local.db_application_user
    } : {})
  }

  dynamic "vpc_config" {
    for_each = local.rds_enabled ? [1] : []
    content {
      subnet_ids         = aws_subnet.private[*].id
      security_group_ids = [aws_security_group.lambda[0].id]
    }
  }

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
  depends_on = [aws_iam_role_policy.facts, aws_iam_role_policy_attachment.facts_vpc]
}

resource "aws_lambda_function_event_invoke_config" "facts" {
  count                        = local.facts_enabled ? 1 : 0
  function_name                = aws_lambda_function.facts[0].function_name
  maximum_event_age_in_seconds = 1800
  maximum_retry_attempts       = 2
  destination_config {
    on_failure { destination = aws_sqs_queue.facts_failure["execution"].arn }
  }
}

resource "aws_scheduler_schedule_group" "facts" {
  count = local.facts_enabled && local.facts_group_managed ? 1 : 0
  name  = local.facts_group_name
}

resource "aws_iam_role" "facts_scheduler" {
  count = local.facts_enabled ? 1 : 0
  name  = "${local.facts_function_name}-scheduler"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow", Principal = { Service = "scheduler.amazonaws.com" }, Action = "sts:AssumeRole"
      Condition = { StringEquals = {
        "aws:SourceAccount" = data.aws_caller_identity.current.account_id
        "aws:SourceArn"     = local.facts_group_arn
      } }
    }]
  })
}

resource "aws_iam_role_policy" "facts_scheduler" {
  count = local.facts_enabled ? 1 : 0
  name  = "invoke-facts"
  role  = aws_iam_role.facts_scheduler[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "lambda:InvokeFunction", Resource = local.facts_function_arn },
      { Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.facts_failure["delivery"].arn },
    ]
  })
}

resource "aws_scheduler_schedule" "facts" {
  count               = local.facts_enabled ? 1 : 0
  name                = local.facts_schedule_name
  group_name          = local.facts_group_name
  schedule_expression = "rate(1 hour)"
  state               = var.facts_schedule_enabled ? "ENABLED" : "DISABLED"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = aws_lambda_function.facts[0].arn
    role_arn = aws_iam_role.facts_scheduler[0].arn
    input    = jsonencode({ lcwTask = "lcw.facts-forward", argv = [] })
    retry_policy {
      maximum_event_age_in_seconds = 1800
      maximum_retry_attempts       = 2
    }
    dead_letter_config { arn = aws_sqs_queue.facts_failure["delivery"].arn }
  }
  depends_on = [aws_iam_role_policy.facts_scheduler, aws_lambda_function_event_invoke_config.facts, aws_scheduler_schedule_group.facts]
}
