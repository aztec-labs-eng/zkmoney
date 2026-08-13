# Push notification queue: the broadcast CLI (later the campaign console endpoint) enqueues one
# message per recorded notification; the worker consumes and delivers via web-push. Permanent
# failures are settled in the app's push_notification table and their messages deleted, so the
# DLQ only collects messages that kept failing transiently through the redrive cap.

resource "aws_sqs_queue" "push_dlq" {
  name                      = "zkmoney-launch-campaign-push-dlq-${var.environment}"
  message_retention_seconds = 1209600 # 14 days to inspect what kept failing
}

resource "aws_sqs_queue" "push" {
  name = "zkmoney-launch-campaign-push-${var.environment}"
  # Comfortably longer than one web-push send; a crashed worker's messages reappear after this.
  visibility_timeout_seconds = 60
  message_retention_seconds  = 345600 # 4 days; a launch-wave notification older than that is stale
  receive_wait_time_seconds  = 20     # long polling by default

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.push_dlq.arn
    maxReceiveCount     = 5
  })
}

# Both the broadcaster (send) and the worker (receive/delete) run with this user's credentials
# (PUSH_SQS_ACCESS_KEY_ID / PUSH_SQS_SECRET_ACCESS_KEY). Keys are created out-of-band, like the
# OG writer's:
#   aws iam create-access-key --user-name launch-campaign-push-<env>
resource "aws_iam_user" "push" {
  name = "launch-campaign-push-${var.environment}"
}

resource "aws_iam_user_policy" "push" {
  name = "push-queue-send-receive"
  user = aws_iam_user.push.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "sqs:SendMessage",
        "sqs:ReceiveMessage",
        "sqs:DeleteMessage",
        "sqs:GetQueueAttributes",
      ]
      Resource = aws_sqs_queue.push.arn
    }]
  })
}
