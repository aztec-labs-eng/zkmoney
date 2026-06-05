# A Lambda function backed by an SQS event source mapping.
#
# Use case: an HTTP service enqueues a job; this Lambda drains the queue. The
# code lives in the repo (e.g. packages/backend/<service>/src/lambda/<name>.ts)
# and is packaged by CI into a zip uploaded to a known S3 location, or
# deployed as a container image. This module declares the function expecting
# either source.

resource "aws_cloudwatch_log_group" "this" {
  name              = "/aws/lambda/${var.name}"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

# ─── IAM ─────────────────────────────────────────────────────────────────────

data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  name               = "${var.name}-lambda"
  assume_role_policy = data.aws_iam_policy_document.assume.json
  tags               = var.tags
}

# Standard Lambda execution: CloudWatch Logs only.
resource "aws_iam_role_policy_attachment" "basic" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# VPC execution role if the Lambda lives in private subnets.
resource "aws_iam_role_policy_attachment" "vpc" {
  count      = length(var.subnet_ids) > 0 ? 1 : 0
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

# SQS permissions: receive + delete on the source queue.
data "aws_iam_policy_document" "sqs" {
  statement {
    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes",
    ]
    resources = [var.queue_arn]
  }
}

resource "aws_iam_role_policy" "sqs" {
  name   = "${var.name}-sqs"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.sqs.json
}

# Optional SSM Parameter Store read scoped to the path-prefix ARN patterns
# in var.runtime_secret_arns (typically [common, service]).
data "aws_iam_policy_document" "secrets" {
  count = length(var.runtime_secret_arns) == 0 ? 0 : 1

  statement {
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:DescribeParameters",
    ]
    resources = var.runtime_secret_arns
  }

  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringLike"
      variable = "kms:ViaService"
      values   = ["ssm.*.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "secrets" {
  count  = length(var.runtime_secret_arns) == 0 ? 0 : 1
  name   = "${var.name}-secrets"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.secrets[0].json
}

# ─── Function ────────────────────────────────────────────────────────────────

resource "aws_lambda_function" "this" {
  function_name = var.name
  role          = aws_iam_role.this.arn

  # Container image vs zip — pass exactly one set.
  package_type = var.image_uri == null ? "Zip" : "Image"
  image_uri    = var.image_uri

  filename         = var.image_uri == null ? var.zip_path : null
  source_code_hash = var.image_uri == null ? var.zip_source_hash : null
  handler          = var.image_uri == null ? var.handler : null
  runtime          = var.image_uri == null ? var.runtime : null

  memory_size = var.memory_mb
  timeout     = var.timeout_seconds

  environment {
    variables = var.env
  }

  dynamic "vpc_config" {
    for_each = length(var.subnet_ids) > 0 ? [1] : []
    content {
      subnet_ids         = var.subnet_ids
      security_group_ids = var.security_group_ids
    }
  }

  reserved_concurrent_executions = var.reserved_concurrency

  tracing_config {
    mode = "Active"
  }

  # Code source-of-truth split: CI roll jobs own the code (pushed via
  # `aws lambda update-function-code` outside Terraform); Terraform owns the
  # rest of the function. Ignoring the zip attrs means applies never regress
  # the code to a stale tfvars-pointed zip (e.g. the bring-up stub). Create
  # is unaffected — first apply still ships var.zip_path.
  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }

  depends_on = [
    aws_iam_role_policy_attachment.basic,
    aws_iam_role_policy_attachment.vpc,
    aws_cloudwatch_log_group.this,
  ]

  tags = var.tags
}

# ─── SQS event source ────────────────────────────────────────────────────────

resource "aws_lambda_event_source_mapping" "sqs" {
  event_source_arn                   = var.queue_arn
  function_name                      = aws_lambda_function.this.arn
  batch_size                         = var.batch_size
  maximum_batching_window_in_seconds = var.batching_window_seconds
  function_response_types            = ["ReportBatchItemFailures"]
}
