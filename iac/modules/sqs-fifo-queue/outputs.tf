output "arn" {
  value = aws_sqs_queue.this.arn
}

output "url" {
  description = "Pass to producer/consumer code as the SQS queue URL."
  value       = aws_sqs_queue.this.url
}

output "name" {
  value = aws_sqs_queue.this.name
}

output "dlq_arn" {
  value = aws_sqs_queue.dlq.arn
}

output "dlq_url" {
  value = aws_sqs_queue.dlq.url
}
