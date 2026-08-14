# The campaign API: one Node 22 Lambda serving the whole backend
# (packages/launch-campaign-web/src/api/lambda.ts) behind an API Gateway HTTP API (payload v2,
# $default route and stage). Vercel hosts only the static front end and rewrites /api/:path* and
# /invite/:code to this API's custom domain. The Lambda's static secrets live in one Secrets
# Manager JSON document, and its CryptoAdapter encrypts OAuth tokens at rest against a rotated
# customer-managed KMS key.
#
# Build the bundle before applying (the zip is a local build artifact, not committed):
#   cd packages/launch-campaign-web && pnpm build:api-lambda

locals {
  api_lambda_zip    = "${path.module}/../../packages/launch-campaign-web/dist-lambda/api-lambda.zip"
  api_function_name = "launch-campaign-api-${var.environment}"
  # Written out by hand (not referenced off the resource) so the role policy can allow the
  # function to async-invoke itself without a resource cycle.
  api_function_arn = "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.api_function_name}"
}

# Rotated CMK backing the API's CryptoAdapter (src/api/aws/kms.ts; X OAuth tokens at rest).
resource "aws_kms_key" "api_crypto" {
  description         = "launch-campaign API token encryption (${var.environment})"
  enable_key_rotation = true
}

resource "aws_kms_alias" "api_crypto" {
  name          = "alias/launch-campaign-api-${var.environment}"
  target_key_id = aws_kms_key.api_crypto.key_id
}

# Static production secrets as one JSON document (BETTER_AUTH_SECRET, X_CLIENT_ID/SECRET,
# DATABASE_URL, BETTER_AUTH_URL, INVITE_LINK_BASE_URL, INVITE_COOKIE_DOMAIN, XAI_API_KEY,
# VAPID_PUBLIC_KEY, BASIC_AUTH_*, ...). The Lambda merges it into process.env on cold start
# (src/api/aws/secrets.ts). The value is set out-of-band so no secret enters TF state:
#   aws secretsmanager put-secret-value \
#     --secret-id launch-campaign-api-<env> --secret-string file://secrets.json
resource "aws_secretsmanager_secret" "api" {
  name = "launch-campaign-api-${var.environment}"
}

resource "aws_iam_role" "api_lambda" {
  name = "launch-campaign-api-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

# Pre-created with retention so the role needs no logs:CreateLogGroup.
resource "aws_cloudwatch_log_group" "api_lambda" {
  name              = "/aws/lambda/${local.api_function_name}"
  retention_in_days = 30
}

resource "aws_iam_role_policy" "api_lambda" {
  name = "api-runtime"
  role = aws_iam_role.api_lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.api_lambda.arn}:*"
      },
      {
        # Exactly what the CryptoAdapter calls; no GenerateDataKey (payloads are far under the
        # 4KB direct-encryption limit, so there is no envelope scheme).
        Effect   = "Allow"
        Action   = ["kms:Encrypt", "kms:Decrypt"]
        Resource = aws_kms_key.api_crypto.arn
      },
      {
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.api.arn
      },
      {
        # OG cards, same shape as the og_writer user's policy; the Lambda uses its role instead
        # of static keys (the OG_IMAGE_S3_ACCESS_KEY_* env vars stay unset on it).
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = "${aws_s3_bucket.og_images.arn}/og/*"
      },
      {
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.og_images.arn
      },
      {
        # Async self-invocation for off-request work (OG card generation,
        # src/api/aws/background.ts); itself and nothing else.
        Effect   = "Allow"
        Action   = "lambda:InvokeFunction"
        Resource = local.api_function_arn
      },
      ], local.rds_enabled ? [
      {
        # The db-bootstrap invoke task creates the static app role with the RDS-managed master
        # credentials (rds.tf).
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_db_instance.campaign[0].master_user_secret[0].secret_arn
      },
    ] : [])
  })
}

resource "aws_lambda_function" "api" {
  function_name    = local.api_function_name
  role             = aws_iam_role.api_lambda.arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  filename         = local.api_lambda_zip
  source_code_hash = filebase64sha256(local.api_lambda_zip)
  # Under API Gateway's hard 29s integration timeout. Proof verification (bb.js wasm) is the
  # slowest request and CPU scales with memory.
  timeout     = 28
  memory_size = 1024

  environment {
    # Infrastructure-derived config lives here, not in the secret; function env wins over
    # same-named secret keys (src/api/aws/secrets.ts).
    variables = merge(
      {
        CAMPAIGN_SECRETS_ARN = aws_secretsmanager_secret.api.arn
        CAMPAIGN_KMS_KEY_ID  = aws_kms_key.api_crypto.arn
        OG_IMAGE_BUCKET      = aws_s3_bucket.og_images.bucket
        OG_IMAGE_S3_REGION   = var.aws_region
      },
      local.cdn_domain != null ? { OG_IMAGE_PUBLIC_BASE_URL = "https://${local.cdn_domain}" } : {},
      # The db-admin invoke tasks (bootstrap with master credentials, migrations) read these.
      local.rds_enabled ? {
        CAMPAIGN_RDS_MASTER_SECRET_ARN = aws_db_instance.campaign[0].master_user_secret[0].secret_arn
        CAMPAIGN_RDS_HOST              = aws_db_instance.campaign[0].address
        CAMPAIGN_RDS_DATABASE          = aws_db_instance.campaign[0].db_name
      } : {},
    )
  }

  # Staging/prod: joined to the campaign VPC so the private RDS is reachable (rds.tf); egress
  # runs through the NAT gateway. Dev has no VPC.
  dynamic "vpc_config" {
    for_each = local.rds_enabled ? [1] : []
    content {
      subnet_ids         = aws_subnet.private[*].id
      security_group_ids = [aws_security_group.lambda[0].id]
    }
  }

  depends_on = [aws_cloudwatch_log_group.api_lambda]
}

resource "aws_iam_role_policy_attachment" "api_lambda_vpc" {
  count      = local.rds_enabled ? 1 : 0
  role       = aws_iam_role.api_lambda.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

resource "aws_cloudwatch_log_group" "api_gateway" {
  name              = "/aws/apigateway/${local.api_function_name}"
  retention_in_days = 30
}

resource "aws_apigatewayv2_api" "api" {
  name          = local.api_function_name
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "api_default" {
  api_id    = aws_apigatewayv2_api.api.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

resource "aws_apigatewayv2_stage" "api_default" {
  api_id      = aws_apigatewayv2_api.api.id
  name        = "$default"
  auto_deploy = true

  # Basic auth is checked inside the Lambda, so unthrottled floods still invoke and bill;
  # same limits as the backend tier's paylink API.
  default_route_settings {
    throttling_burst_limit = 200
    throttling_rate_limit  = 100
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api_gateway.arn
    format = jsonencode({
      requestId        = "$context.requestId"
      ip               = "$context.identity.sourceIp"
      requestTime      = "$context.requestTime"
      httpMethod       = "$context.httpMethod"
      path             = "$context.path"
      status           = "$context.status"
      responseLength   = "$context.responseLength"
      integrationError = "$context.integrationErrorMessage"
    })
  }
}

resource "aws_lambda_permission" "api_gateway" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*"
}

# Custom domain the Vercel rewrite targets. The ACM certificate comes from iac/dns (dev and
# staging) or is requested and DNS-validated out-of-band (prod, until its domains are decided).
# Dev/staging need no -var flags: the domain below is fixed, and the certificate and zone are
# looked up.
# -var api_domain overrides; an empty string disables the custom domain entirely (e.g. a fresh
# account where iac/dns hasn't applied yet). Without a zone, point the domain's CNAME at the
# api_custom_domain_target output.
locals {
  default_api_domains = { dev = "api.launch.dev.zk.money", staging = "api.launch.staging.zk.money" }
  managed_zone_names  = { dev = "dev.zk.money", staging = "staging.zk.money" }

  api_domain = var.api_domain == "" ? null : (
    var.api_domain != null ? var.api_domain : lookup(local.default_api_domains, var.environment, null)
  )
}

data "aws_acm_certificate" "api" {
  count       = local.api_domain != null && var.api_certificate_arn == null ? 1 : 0
  domain      = local.api_domain
  statuses    = ["ISSUED"]
  most_recent = true
}

data "aws_route53_zone" "env" {
  count = (local.api_domain != null || local.cdn_domain != null) && var.dns_zone_id == null && lookup(local.managed_zone_names, var.environment, null) != null ? 1 : 0
  name  = local.managed_zone_names[var.environment]
}

locals {
  api_certificate_arn = var.api_certificate_arn != null ? var.api_certificate_arn : one(data.aws_acm_certificate.api[*].arn)
  route53_zone_id     = var.dns_zone_id != null ? var.dns_zone_id : one(data.aws_route53_zone.env[*].zone_id)
}

resource "aws_apigatewayv2_domain_name" "api" {
  count       = local.api_domain != null ? 1 : 0
  domain_name = local.api_domain

  domain_name_configuration {
    certificate_arn = local.api_certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }

  lifecycle {
    precondition {
      condition     = local.api_certificate_arn != null
      error_message = "No certificate for api_domain: pass api_certificate_arn (or apply iac/dns first for dev)."
    }
  }
}

resource "aws_apigatewayv2_api_mapping" "api" {
  count       = local.api_domain != null ? 1 : 0
  api_id      = aws_apigatewayv2_api.api.id
  domain_name = aws_apigatewayv2_domain_name.api[0].id
  stage       = aws_apigatewayv2_stage.api_default.id
}

resource "aws_route53_record" "api" {
  count   = local.api_domain != null && local.route53_zone_id != null ? 1 : 0
  zone_id = local.route53_zone_id
  name    = local.api_domain
  type    = "A"

  alias {
    name                   = aws_apigatewayv2_domain_name.api[0].domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.api[0].domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }
}
