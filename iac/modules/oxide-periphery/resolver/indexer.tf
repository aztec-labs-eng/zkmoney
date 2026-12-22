# The handover indexer: the gateway's image in indexer mode, run every 5 minutes. It keeps the index of the
# operator's handovers in the gateway's SQL store, so a resolve reads at most the blocks the index has not reached.
# The Lambda Web Adapter posts each scheduled event to the indexer's /events, and a failed run answers 500, which
# fails the invocation.
resource "aws_lambda_function" "indexer" {
  count         = var.gateway == null ? 0 : 1
  function_name = "${local.short}-indexer"
  description   = "Indexes the resolver operator's handovers into the gateway's store."
  role          = aws_iam_role.indexer.arn
  package_type  = "Image"
  image_uri     = local.image_uri
  architectures = ["x86_64"]
  memory_size   = 1024
  # A run starts no query after 90 seconds, so it ends well inside the timeout.
  timeout = 120
  # Runs never overlap, so each run extends the cursor that the last one left.
  reserved_concurrent_executions = 1
  vpc_config {
    subnet_ids         = local.network.service_subnet_ids
    security_group_ids = [aws_security_group.indexer.id]
  }
  environment {
    variables = {
      LOG_JSON                             = "1"
      AWS_LWA_ERROR_STATUS_CODES           = "500"
      OXIDE_RESOLVER_MODE                  = "indexer"
      OXIDE_RESOLVER_OPERATOR_ID           = var.operator_id
      OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS = var.gateway.name_registry_address
      OXIDE_RESOLVER_OPERATOR_ADDRESS      = var.gateway.operator_address
      OXIDE_RESOLVER_DB_SCHEMA             = var.db_schema
      OXIDE_RESOLVER_DB_URL_SECRET_ID      = local.secret_arns["db-url"]
      OXIDE_RESOLVER_L1_RPC_URL_SECRET_ID  = local.secret_arns["l1-rpc-url"]
    }
  }
  depends_on = [aws_cloudwatch_log_group.indexer]
}

resource "aws_cloudwatch_event_rule" "indexer" {
  count               = var.gateway == null ? 0 : 1
  name                = "${local.name}-indexer"
  schedule_expression = "rate(5 minutes)"
}
resource "aws_cloudwatch_event_target" "indexer" {
  count     = var.gateway == null ? 0 : 1
  rule      = aws_cloudwatch_event_rule.indexer[0].name
  target_id = "handover-indexer"
  arn       = aws_lambda_function.indexer[0].arn
}
resource "aws_lambda_permission" "indexer_events" {
  count         = var.gateway == null ? 0 : 1
  statement_id  = "events-invoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.indexer[0].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.indexer[0].arn
}

# Two failed runs within 15 minutes: the index stops moving, and resolves read more blocks from L1.
resource "aws_cloudwatch_metric_alarm" "indexer_errors" {
  count               = var.gateway == null ? 0 : 1
  alarm_name          = "${local.name}-indexer-errors"
  alarm_description   = "The handover indexer failed at least twice within 15 minutes. Its log group holds each run's error."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 900
  evaluation_periods  = 1
  threshold           = 2
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions          = { FunctionName = aws_lambda_function.indexer[0].function_name }
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
