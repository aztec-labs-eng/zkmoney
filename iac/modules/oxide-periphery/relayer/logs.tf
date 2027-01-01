resource "aws_cloudwatch_log_group" "relayer" {
  name              = "/zkmoney/relayer/${var.target}/${var.relayer_id}"
  retention_in_days = var.log_retention_days
}

# The relayer logs JSON, and an error line is level 50. A failed poll logs one.
resource "aws_cloudwatch_log_metric_filter" "errors" {
  name           = "${local.name}-errors"
  log_group_name = aws_cloudwatch_log_group.relayer.name
  pattern        = "{ $.level >= 50 }"
  metric_transformation {
    name      = "${local.name}-errors"
    namespace = local.metrics_namespace
    value     = "1"
  }
}

resource "aws_cloudwatch_log_group" "prover" {
  count = var.prover == null ? 0 : 1

  name              = "/zkmoney/relayer/${var.target}/${var.relayer_id}/prover"
  retention_in_days = var.log_retention_days
}
