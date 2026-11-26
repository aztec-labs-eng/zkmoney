# The API, its authorizer, stage, domains, certificates, WAF and CloudFront distribution are in the foundation files.
resource "aws_apigatewayv2_integration" "gateway" {
  count                  = var.gateway == null ? 0 : 1
  api_id                 = aws_apigatewayv2_api.resolver.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_alias.gateway[0].invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = var.api_integration_timeout_ms
}
resource "aws_apigatewayv2_route" "resolver" {
  for_each           = var.gateway == null ? toset([]) : toset(["GET /{sender}/{data}", "POST /", "GET /health"])
  api_id             = aws_apigatewayv2_api.resolver.id
  route_key          = each.value
  target             = "integrations/${aws_apigatewayv2_integration.gateway[0].id}"
  authorization_type = "CUSTOM"
  authorizer_id      = aws_apigatewayv2_authorizer.origin.id
}
resource "aws_lambda_permission" "gateway" {
  count         = var.gateway == null ? 0 : 1
  statement_id  = "AllowResolverApi"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.gateway[0].function_name
  qualifier     = aws_lambda_alias.gateway[0].name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.resolver.execution_arn}/*/*"
}
