# Faucet: one Lambda behind a regional HTTP API. Live DNS stays with Vercel until the handoff.
locals {
  faucet      = local.production ? 1 : 0
  faucet_host = "faucet.zk.money"
}

module "web_faucet_secret" {
  count   = local.faucet
  source  = "../modules/lib/service-secret"
  env     = var.environment
  service = "web-faucet"
}

module "web_faucet" {
  count               = local.faucet
  source              = "../modules/lib/lambda-function"
  name                = "obsidion-prod-web-faucet"
  zip_path            = "${path.module}/../scripts/lambda-stub.zip"
  zip_source_hash     = filebase64sha256("${path.module}/../scripts/lambda-stub.zip")
  handler             = "index.handler"
  runtime             = "nodejs24.x"
  timeout_seconds     = 25
  publish             = true
  runtime_secret_arns = [module.web_faucet_secret[0].path_arn, module.web_faucet_secret[0].arn_pattern]
  env = {
    PUBLIC_BASE_URL       = "https://${local.faucet_host}"
    FAUCET_DRIPS_ENABLED  = "true"
    FAUCET_COOLDOWN_TABLE = aws_dynamodb_table.web_faucet_cooldown[0].name
  }
}

# CI publishes versions and moves this alias.
resource "aws_lambda_alias" "web_faucet" {
  count            = local.faucet
  name             = "live"
  function_name    = module.web_faucet[0].function_name
  function_version = module.web_faucet[0].version

  lifecycle {
    ignore_changes = [function_version]
  }
}

# Regional wildcard owned by the app tier.
data "aws_acm_certificate" "web_faucet" {
  count       = local.faucet
  domain      = "*.zk.money"
  statuses    = ["ISSUED"]
  types       = ["AMAZON_ISSUED"]
  most_recent = true
}

resource "aws_apigatewayv2_api" "web_faucet" {
  count                        = local.faucet
  name                         = "obsidion-prod-web-faucet"
  protocol_type                = "HTTP"
  disable_execute_api_endpoint = true
}

resource "aws_apigatewayv2_integration" "web_faucet" {
  count                  = local.faucet
  api_id                 = aws_apigatewayv2_api.web_faucet[0].id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_alias.web_faucet[0].invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 29000
}

resource "aws_apigatewayv2_route" "web_faucet" {
  count     = local.faucet
  api_id    = aws_apigatewayv2_api.web_faucet[0].id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.web_faucet[0].id}"
}

resource "aws_cloudwatch_log_group" "web_faucet_access" {
  count             = local.faucet
  name              = "/aws/apigateway/obsidion-prod-web-faucet"
  retention_in_days = 30
}

resource "aws_apigatewayv2_stage" "web_faucet" {
  count       = local.faucet
  api_id      = aws_apigatewayv2_api.web_faucet[0].id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 20
    throttling_rate_limit  = 10
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.web_faucet_access[0].arn
    format = jsonencode({
      requestId = "$context.requestId"
      method    = "$context.httpMethod"
      status    = "$context.status"
      latency   = "$context.integrationLatency"
      error     = "$context.integrationErrorMessage"
    })
  }
}

resource "aws_lambda_permission" "web_faucet" {
  count         = local.faucet
  function_name = module.web_faucet[0].function_name
  qualifier     = aws_lambda_alias.web_faucet[0].name
  action        = "lambda:InvokeFunction"
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.web_faucet[0].execution_arn}/${aws_apigatewayv2_stage.web_faucet[0].name}/${aws_apigatewayv2_route.web_faucet[0].route_key}"
}

resource "aws_apigatewayv2_domain_name" "web_faucet" {
  count       = local.faucet
  domain_name = local.faucet_host

  domain_name_configuration {
    certificate_arn = data.aws_acm_certificate.web_faucet[0].arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }
}

resource "aws_apigatewayv2_api_mapping" "web_faucet" {
  count       = local.faucet
  api_id      = aws_apigatewayv2_api.web_faucet[0].id
  domain_name = aws_apigatewayv2_domain_name.web_faucet[0].id
  stage       = aws_apigatewayv2_stage.web_faucet[0].id
}

resource "aws_ssm_parameter" "web_faucet_fact" {
  for_each = local.production ? {
    "function-name" = module.web_faucet[0].function_name
    "alias-name"    = aws_lambda_alias.web_faucet[0].name
  } : {}

  name  = "/obsidion/${var.environment}/facts/static-sites/web-faucet/${each.key}"
  type  = "String"
  value = each.value
}

output "web_faucet" {
  description = "Faucet publish names and the regional cutover target; null on staging."
  value = local.production ? {
    function_name  = module.web_faucet[0].function_name
    alias_name     = aws_lambda_alias.web_faucet[0].name
    version        = module.web_faucet[0].version
    target_domain  = aws_apigatewayv2_domain_name.web_faucet[0].domain_name_configuration[0].target_domain_name
    hosted_zone_id = aws_apigatewayv2_domain_name.web_faucet[0].domain_name_configuration[0].hosted_zone_id
  } : null
}

# Adopts the hand-made record. Delete the import once the importing apply has landed.
import {
  for_each = local.production ? toset([local.faucet_host]) : toset([])
  to       = aws_route53_record.web_faucet[0]
  id       = "${data.aws_route53_zone.apex.zone_id}_${each.key}_CNAME"
}

resource "aws_route53_record" "web_faucet" {
  count   = local.faucet
  zone_id = data.aws_route53_zone.apex.zone_id
  name    = local.faucet_host
  type    = "CNAME"
  ttl     = 300
  records = [aws_apigatewayv2_domain_name.web_faucet[0].domain_name_configuration[0].target_domain_name]
}

resource "aws_dynamodb_table" "web_faucet_cooldown" {
  count        = local.faucet
  name         = "obsidion-prod-web-faucet-cooldown"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "key"
  attribute {
    name = "key"
    type = "S"
  }
  ttl {
    attribute_name = "ttl"
    enabled        = true
  }
}

resource "aws_iam_role_policy" "web_faucet_cooldown" {
  count = local.faucet
  name  = "web-faucet-cooldown"
  role  = module.web_faucet[0].role_name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "dynamodb:PutItem"
      Resource = aws_dynamodb_table.web_faucet_cooldown[0].arn
    }]
  })
}
