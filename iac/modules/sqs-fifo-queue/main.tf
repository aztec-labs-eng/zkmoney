# SQS FIFO queue with content-based deduplication and a sibling DLQ.
#
# FIFO + content_based_deduplication = "the same body sent twice within the
# 5-minute dedup window is dropped on receive." Pair with a stable
# message_group_id (e.g. paylinkId) so deliveries for one paylink are ordered
# but different paylinks fan out across consumers.

resource "aws_sqs_queue" "dlq" {
  name                        = "${var.name}-dlq.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = var.dlq_retention_seconds
  tags                        = var.tags
}

resource "aws_sqs_queue" "this" {
  name                        = "${var.name}.fifo"
  fifo_queue                  = true
  content_based_deduplication = true

  visibility_timeout_seconds = var.visibility_timeout_seconds
  message_retention_seconds  = var.retention_seconds
  receive_wait_time_seconds  = 20 # long-poll by default

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = var.max_receive_count
  })

  tags = var.tags
}
