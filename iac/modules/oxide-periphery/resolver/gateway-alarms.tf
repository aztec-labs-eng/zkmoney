resource "aws_cloudwatch_metric_alarm" "gateway_errors" {
  count               = var.gateway == null ? 0 : 1
  alarm_name          = "${local.name}-gateway-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  dimensions          = { FunctionName = aws_lambda_function.gateway[0].function_name }
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
resource "aws_cloudwatch_metric_alarm" "gateway_duration" {
  count               = var.gateway == null ? 0 : 1
  alarm_name          = "${local.name}-gateway-duration"
  namespace           = "AWS/Lambda"
  metric_name         = "Duration"
  extended_statistic  = "p95"
  period              = 300
  evaluation_periods  = 1
  threshold           = var.api_integration_timeout_ms * 0.8
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  dimensions          = { FunctionName = aws_lambda_function.gateway[0].function_name }
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
resource "aws_cloudwatch_metric_alarm" "gateway_throttles" {
  count               = var.gateway == null ? 0 : 1
  alarm_name          = "${local.name}-gateway-throttles"
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  dimensions          = { FunctionName = aws_lambda_function.gateway[0].function_name }
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
