# paylink-api — serverless paylink storage (DynamoDB + 2 Lambdas + API Gateway
# HTTP API + CloudFront). DynamoDB TTL drops claimed paylinks; hash-as-bearer-token
# is by design. GET/PUT split into two Lambdas to scope IAM (GET handler holds only
# dynamodb:GetItem; PUT holds only dynamodb:PutItem).

module "table" {
  source = "../../../lib/dynamodb-kv-table"

  name          = "${var.name_prefix}-paylinks"
  partition_key = "hash"
  ttl_attribute = "ttl"

  point_in_time_recovery = var.point_in_time_recovery
  deletion_protection    = var.deletion_protection
}

module "get" {
  source = "../../../lib/lambda-function"

  name = "${var.name_prefix}-paylink-get"

  zip_path        = var.get_lambda_zip_path
  zip_source_hash = filebase64sha256(var.get_lambda_zip_path)
  handler         = "index.handler"
  runtime         = "nodejs22.x"
  memory_mb       = 256
  timeout_seconds = 5

  env = {
    # AWS_REGION omitted — Lambda reserved key, injected by the runtime.
    PAYLINK_TABLE = module.table.name
  }

  reserved_concurrency = var.reserved_concurrency
}

module "store" {
  source = "../../../lib/lambda-function"

  name = "${var.name_prefix}-paylink-store"

  zip_path        = var.store_lambda_zip_path
  zip_source_hash = filebase64sha256(var.store_lambda_zip_path)
  handler         = "index.handler"
  runtime         = "nodejs22.x"
  memory_mb       = 256
  timeout_seconds = 5

  env = {
    # AWS_REGION omitted — Lambda reserved key, injected by the runtime.
    PAYLINK_TABLE    = module.table.name
    PAYLINK_TTL_DAYS = var.paylink_ttl_days
  }

  reserved_concurrency = var.reserved_concurrency
}

# Per-handler IAM scoping. GET reads only; PUT writes only.
data "aws_iam_policy_document" "get" {
  statement {
    actions   = ["dynamodb:GetItem"]
    resources = [module.table.arn]
  }
}

data "aws_iam_policy_document" "store" {
  statement {
    actions   = ["dynamodb:PutItem"]
    resources = [module.table.arn]
  }
}

resource "aws_iam_role_policy" "get" {
  name   = "ddb-get"
  role   = module.get.role_name
  policy = data.aws_iam_policy_document.get.json
}

resource "aws_iam_role_policy" "store" {
  name   = "ddb-put"
  role   = module.store.role_name
  policy = data.aws_iam_policy_document.store.json
}

# ── API Gateway HTTP API ─────────────────────────────────────────────────────

resource "aws_apigatewayv2_api" "this" {
  name          = "${var.name_prefix}-paylink"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = ["*"]
    allow_methods = ["GET", "POST", "OPTIONS"]
    allow_headers = ["content-type"]
    max_age       = 86400
  }
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/apigw/${var.name_prefix}-paylink"
  retention_in_days = 30
}

resource "aws_apigatewayv2_stage" "this" {
  api_id      = aws_apigatewayv2_api.this.id
  name        = "$default"
  auto_deploy = true

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api.arn
    format = jsonencode({
      requestId      = "$context.requestId"
      ip             = "$context.identity.sourceIp"
      requestTime    = "$context.requestTime"
      routeKey       = "$context.routeKey"
      status         = "$context.status"
      protocol       = "$context.protocol"
      responseLength = "$context.responseLength"
    })
  }

  default_route_settings {
    throttling_burst_limit = 200
    throttling_rate_limit  = 100
  }
}

resource "aws_apigatewayv2_integration" "get" {
  api_id                 = aws_apigatewayv2_api.this.id
  integration_type       = "AWS_PROXY"
  integration_uri        = module.get.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_integration" "store" {
  api_id                 = aws_apigatewayv2_api.this.id
  integration_type       = "AWS_PROXY"
  integration_uri        = module.store.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "get" {
  api_id    = aws_apigatewayv2_api.this.id
  route_key = "GET /paylink/{hash}"
  target    = "integrations/${aws_apigatewayv2_integration.get.id}"
}

resource "aws_apigatewayv2_route" "store" {
  api_id    = aws_apigatewayv2_api.this.id
  route_key = "POST /paylink/store"
  target    = "integrations/${aws_apigatewayv2_integration.store.id}"
}

resource "aws_lambda_permission" "get" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = module.get.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.this.execution_arn}/*/*"
}

resource "aws_lambda_permission" "store" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = module.store.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.this.execution_arn}/*/*"
}

# CloudFront in front. The API Gateway endpoint hostname strips the stage prefix
# because we use $default.
module "cloudfront" {
  source = "../../../lib/cloudfront-origin"

  name = "${var.name_prefix}-paylink"
  # API Gateway invoke URL host portion. Strip https:// + path.
  origin_domain_name = replace(aws_apigatewayv2_api.this.api_endpoint, "https://", "")

  aliases             = [var.alias]
  acm_certificate_arn = var.acm_certificate_arn

  web_acl_arn = var.web_acl_arn

  # GET responses are deterministic per hash (encrypted blob doesn't change).
  # 60s default catches the typical "click to claim" round-trip; 5min max
  # caps how stale a cached view can be after a TTL eviction.
  cache_ttl = {
    min     = 0
    default = 60
    max     = 300
  }

  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}
