# Reminder-email sweep (ULT-1048): EventBridge Scheduler invokes the API function with the
# lcw.send-expiry-reminders task event (src/api/reminder-sweep.ts) every 5 minutes, which is what
# keeps the 24h-before-expiry reminder inside its ±5 minute acceptance window. The sweep is a no-op
# until the Mailgun keys land in the API secret.

resource "aws_scheduler_schedule" "reminder_sweep" {
  name                = "launch-campaign-reminder-sweep-${var.environment}"
  schedule_expression = "rate(5 minutes)"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.api.arn
    role_arn = aws_iam_role.reminder_sweep_scheduler.arn
    input    = jsonencode({ lcwTask = "lcw.send-expiry-reminders" })

    retry_policy {
      # The next 5-minute tick is the retry; the send ledger makes replays safe regardless.
      maximum_retry_attempts = 0
    }
  }
}

resource "aws_iam_role" "reminder_sweep_scheduler" {
  name = "launch-campaign-reminder-sweep-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
      }
    }]
  })
}

resource "aws_iam_role_policy" "reminder_sweep_scheduler" {
  name = "invoke-api-function"
  role = aws_iam_role.reminder_sweep_scheduler.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "lambda:InvokeFunction"
      Resource = local.api_function_arn
    }]
  })
}
