resource "aws_cloudwatch_log_group" "gateway" {
  name              = "/aws/lambda/${local.name}-gateway"
  retention_in_days = var.log_retention_days
}
resource "aws_cloudwatch_log_group" "indexer" {
  name              = "/aws/lambda/${local.short}-indexer"
  retention_in_days = var.log_retention_days
}
resource "aws_cloudwatch_log_group" "authorizer" {
  name              = "/aws/lambda/${local.name}-origin-authorizer"
  retention_in_days = var.log_retention_days
}
resource "aws_cloudwatch_log_group" "bootstrap" {
  name              = "/zkmoney/resolver/${var.target}/${var.operator_id}/bootstrap"
  retention_in_days = var.log_retention_days
}
resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/apigateway/${local.name}"
  retention_in_days = var.log_retention_days
}
