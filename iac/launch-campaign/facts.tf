# Hourly hosted campaign facts forwarder. Dev keeps the API's operator task. The Postgres
# advisory transaction lock serializes overlapping invocations by blocking, not skipping.
locals {
  facts_enabled          = contains(["staging", "prod"], var.environment)
  facts_schedule_enabled = var.environment == "staging" # Production remains disabled until staging has two healthy scheduled runs.
  facts_function_name    = "launch-campaign-facts-${var.environment}"
  facts_lambda_zip       = "${path.module}/../../packages/launch-campaign-web/dist-lambda/facts-lambda.zip"
  facts_ssm_prefix       = "arn:aws:ssm:eu-west-2:${data.aws_caller_identity.current.account_id}:parameter/obsidion/${var.environment}/zkmoney-api"
  facts_posthog_prefix   = var.environment == "prod" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
}

resource "aws_sqs_queue" "facts_failure" {
  count                     = local.facts_enabled ? 1 : 0
  name                      = "launch-campaign-facts-failure-${var.environment}"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_iam_role" "facts_lambda" {
  count = local.facts_enabled ? 1 : 0
  name  = "launch-campaign-facts-lambda-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_cloudwatch_log_group" "facts_lambda" {
  count             = local.facts_enabled ? 1 : 0
  name              = "/aws/lambda/${local.facts_function_name}"
  retention_in_days = 30
}

resource "aws_iam_role_policy" "facts_lambda" {
  count = local.facts_enabled ? 1 : 0
  name  = "facts-runtime"
  role  = aws_iam_role.facts_lambda[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.facts_lambda[0].arn}:*"
      },
      {
        Effect = "Allow"
        Action = "ssm:GetParameters"
        Resource = [
          "${local.facts_ssm_prefix}/${local.facts_posthog_prefix}_API_KEY",
          "${local.facts_ssm_prefix}/${local.facts_posthog_prefix}_PROJECT_ID",
          "${local.facts_ssm_prefix}/${local.facts_posthog_prefix}_HOST",
          "${local.facts_ssm_prefix}/POSTHOG_HOST",
        ]
      },
      {
        Effect   = "Allow"
        Action   = "ssm:GetParameter"
        Resource = local.facts_key_parameter_arn
      },
      {
        Effect   = "Allow"
        Action   = "sqs:SendMessage"
        Resource = aws_sqs_queue.facts_failure[0].arn
      },
      ], local.database_connection_mode == "direct" ? [{
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.api.arn
    }] : [])
  })
}

resource "aws_iam_role_policy" "facts_db_proxy_connect" {
  count = local.facts_enabled && local.rds_proxy_enabled ? 1 : 0
  name  = "db-proxy-connect"
  role  = aws_iam_role.facts_lambda[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "rds-db:connect"
      Resource = "arn:${data.aws_partition.current.partition}:rds-db:${local.region}:${data.aws_caller_identity.current.account_id}:dbuser:${local.db_proxy_resource_id}/${local.db_application_user}"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "facts_lambda_vpc" {
  count      = local.facts_enabled ? 1 : 0
  role       = aws_iam_role.facts_lambda[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

resource "aws_lambda_function" "facts" {
  count            = local.facts_enabled ? 1 : 0
  function_name    = local.facts_function_name
  role             = aws_iam_role.facts_lambda[0].arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  filename         = local.facts_lambda_zip
  source_code_hash = filebase64sha256(local.facts_lambda_zip)
  timeout          = 300
  memory_size      = 1024

  environment {
    variables = merge(
      {
        CAMPAIGN_ENV             = var.environment
        FACTS_SSM_REGION         = "eu-west-2"
        DATABASE_CONNECTION_MODE = local.database_connection_mode
      },
      local.database_connection_mode == "direct" ? {
        CAMPAIGN_SECRETS_ARN = aws_secretsmanager_secret.api.arn
      } : {},
      local.rds_proxy_enabled ? {
        DATABASE_APPLICATION_NAME = local.facts_function_name
        DATABASE_PROXY_AWS_REGION = local.region
        DATABASE_PROXY_DATABASE   = aws_db_instance.campaign[0].db_name
        DATABASE_PROXY_HOST       = aws_db_proxy.campaign[0].endpoint
        DATABASE_PROXY_PORT       = tostring(aws_db_instance.campaign[0].port)
        DATABASE_PROXY_USER       = local.db_application_user
        NODE_EXTRA_CA_CERTS       = "/var/runtime/ca-cert.pem"
      } : {},
    )
  }

  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.lambda[0].id]
  }

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }

  depends_on = [aws_cloudwatch_log_group.facts_lambda, aws_iam_role_policy.facts_lambda, aws_iam_role_policy_attachment.facts_lambda_vpc]
}

resource "aws_lambda_function_event_invoke_config" "facts" {
  count                        = local.facts_enabled ? 1 : 0
  function_name                = aws_lambda_function.facts[0].function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 60

  destination_config {
    on_failure {
      destination = aws_sqs_queue.facts_failure[0].arn
    }
  }
}

resource "aws_iam_role" "facts_scheduler" {
  count = local.facts_enabled ? 1 : 0
  name  = "launch-campaign-facts-scheduler-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnEquals    = { "aws:SourceArn" = "arn:${data.aws_partition.current.partition}:scheduler:${local.region}:${data.aws_caller_identity.current.account_id}:schedule-group/default" }
      }
    }]
  })
}

resource "aws_iam_role_policy" "facts_scheduler" {
  count = local.facts_enabled ? 1 : 0
  name  = "facts-delivery"
  role  = aws_iam_role.facts_scheduler[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "lambda:InvokeFunction"
        Resource = aws_lambda_function.facts[0].arn
      },
      {
        Effect   = "Allow"
        Action   = "sqs:SendMessage"
        Resource = aws_sqs_queue.facts_failure[0].arn
      },
    ]
  })
}

resource "aws_scheduler_schedule" "facts" {
  count                        = local.facts_enabled ? 1 : 0
  name                         = local.facts_function_name
  state                        = local.facts_schedule_enabled ? "ENABLED" : "DISABLED"
  schedule_expression          = "rate(1 hour)"
  schedule_expression_timezone = "UTC"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.facts[0].arn
    role_arn = aws_iam_role.facts_scheduler[0].arn
    input    = jsonencode({ lcwTask = "lcw.facts-forward", argv = [] })

    retry_policy {
      maximum_event_age_in_seconds = 1800
      maximum_retry_attempts       = 2
    }

    dead_letter_config {
      arn = aws_sqs_queue.facts_failure[0].arn
    }
  }

  depends_on = [aws_iam_role_policy.facts_scheduler]
}
