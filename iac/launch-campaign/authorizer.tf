# Cheap origin gate, isolated from the API's database, proof bootstrap and VPC. Both handlers
# ship in api-lambda.zip. The existing API secret remains the single source of rotation values.
locals {
  authorizer_function_name = "launch-campaign-authorizer-${var.environment}"
}

resource "aws_iam_role" "authorizer" {
  name = local.authorizer_function_name
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_cloudwatch_log_group" "authorizer" {
  name              = "/aws/lambda/${local.authorizer_function_name}"
  retention_in_days = 30
}

resource "aws_iam_role_policy" "authorizer" {
  name = "origin-authorizer-runtime"
  role = aws_iam_role.authorizer.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.authorizer.arn}:*"
      },
      {
        # Secrets Manager cannot grant access to individual JSON keys. Deliberately accepted:
        # the role can read this document, but the handler picks only the origin-stamp keys.
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.api.arn
      },
    ]
  })
}

resource "aws_lambda_function" "authorizer" {
  function_name    = local.authorizer_function_name
  role             = aws_iam_role.authorizer.arn
  runtime          = "nodejs22.x"
  handler          = "authorizer.handler"
  filename         = local.api_lambda_zip
  source_code_hash = filebase64sha256(local.api_lambda_zip)
  memory_size      = 128
  timeout          = 5
  environment {
    # Arms the host-scoped preview stamp for launch-pr-<n>.preview.zk.money (iac/zkmoney-app). Prod only.
    variables = merge(
      { CAMPAIGN_SECRETS_ARN = aws_secretsmanager_secret.api.arn },
      var.environment == "prod" ? { CAMPAIGN_PREVIEW_HOST_SUFFIX = "preview.zk.money" } : {},
    )
  }
  # deploy-launch-campaign.yml's update-function-code owns the code; Terraform owns the rest.
  # Ignoring the zip attrs means applies never regress to a stale zip — the first apply still
  # ships the built one. Same split as iac/modules/lib/lambda-function.
  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }

  depends_on = [aws_cloudwatch_log_group.authorizer, aws_iam_role_policy.authorizer]
}

resource "aws_apigatewayv2_authorizer" "edge_stamp" {
  api_id                            = aws_apigatewayv2_api.api.id
  name                              = "edge-stamp"
  authorizer_type                   = "REQUEST"
  authorizer_uri                    = aws_lambda_function.authorizer.invoke_arn
  authorizer_payload_format_version = "2.0"
  enable_simple_responses           = true
  # Both headers key the result cache so a per-host allow is never replayed on another host; every
  # stamping edge sets both, and a request missing either is refused before the authorizer runs.
  identity_sources = ["$request.header.x-campaign-origin-verify", "$request.header.x-forwarded-host"]
  # Cache both allows and denials. Rotation also resets this cache after recycling readers.
  authorizer_result_ttl_in_seconds = 300
}

resource "aws_lambda_permission" "authorizer" {
  statement_id  = "AllowAPIGatewayAuthorizerInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.authorizer.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/authorizers/${aws_apigatewayv2_authorizer.edge_stamp.id}"
}
