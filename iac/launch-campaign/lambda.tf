# Serverless push delivery: Lambda fed by the queue's event source mapping. Nothing polls and
# nothing runs long: the Lambda service invokes the function with batches only when messages
# exist, and the function's partial batch response (ReportBatchItemFailures) maps the app's
# "retry" outcome onto SQS redelivery while everything settled is deleted automatically.
#
# Build the bundle before applying (the zip is a local build artifact, not committed):
#   cd packages/launch-campaign-web && pnpm build:push-lambda

locals {
  push_lambda_zip = "${path.module}/../../packages/launch-campaign-web/dist-lambda/push-lambda.zip"
}

resource "aws_iam_role" "push_lambda" {
  name = "launch-campaign-push-lambda-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "push_lambda" {
  name = "push-queue-consume"
  role = aws_iam_role.push_lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = aws_sqs_queue.push.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "arn:aws:logs:*:*:*"
      },
    ]
  })
}

resource "aws_lambda_function" "push_worker" {
  function_name    = "launch-campaign-push-worker-${var.environment}"
  role             = aws_iam_role.push_lambda.arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  filename         = local.push_lambda_zip
  source_code_hash = filebase64sha256(local.push_lambda_zip)
  # Under the queue's 60s visibility timeout, so an in-flight delivery never overlaps its own
  # redelivery.
  timeout     = 30
  memory_size = 256

  # Secrets (DATABASE_URL, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT) are set
  # out-of-band and never enter TF state:
  #   aws lambda update-function-configuration \
  #     --function-name launch-campaign-push-worker-<env> --environment 'Variables={...}'
  lifecycle {
    ignore_changes = [environment]
  }
}

resource "aws_lambda_event_source_mapping" "push" {
  event_source_arn        = aws_sqs_queue.push.arn
  function_name           = aws_lambda_function.push_worker.arn
  batch_size              = 10
  function_response_types = ["ReportBatchItemFailures"]

  # Bounded fan-out keeps the database connection count and push-service rate friendly.
  scaling_config {
    maximum_concurrency = 5
  }
}
