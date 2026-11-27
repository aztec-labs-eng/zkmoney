resource "aws_cloudwatch_log_group" "relayer" {
  name              = "/zkmoney/relayer/${var.target}/${var.relayer_id}"
  retention_in_days = var.log_retention_days
}
