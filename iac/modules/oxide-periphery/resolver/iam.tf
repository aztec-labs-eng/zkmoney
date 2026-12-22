data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}
data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}
data "aws_iam_policy_document" "proxy_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["rds.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "gateway" {
  name                 = "${local.short}-gateway"
  assume_role_policy   = data.aws_iam_policy_document.lambda_assume.json
  permissions_boundary = var.permissions_boundary_arn
}
resource "aws_iam_role_policy_attachment" "gateway_vpc" {
  role       = aws_iam_role.gateway.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}
resource "aws_iam_role_policy" "gateway_secrets" {
  name = "${local.name}-gateway-secrets"
  role = aws_iam_role.gateway.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [for k in ["db-url", "valkey-url", "circuit-key", "l1-rpc-url"] : local.secret_arns[k]] },
    { Effect = "Allow", Action = ["kms:Decrypt"], Resource = [aws_kms_key.secrets.arn, var.shared_secrets_kms_key_arn] },
    { Effect = "Allow", Action = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"], Resource = var.repository.arn }
  ] })
}

resource "aws_iam_role" "indexer" {
  name                 = "${local.short}-indexer"
  assume_role_policy   = data.aws_iam_policy_document.lambda_assume.json
  permissions_boundary = var.permissions_boundary_arn
}
resource "aws_iam_role_policy_attachment" "indexer_vpc" {
  role       = aws_iam_role.indexer.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}
# The store and the L1 RPC only: the indexer opens no handover, so it never reads the operator's key.
resource "aws_iam_role_policy" "indexer_secrets" {
  name = "${local.name}-indexer-secrets"
  role = aws_iam_role.indexer.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [for k in ["db-url", "l1-rpc-url"] : local.secret_arns[k]] },
    { Effect = "Allow", Action = ["kms:Decrypt"], Resource = [aws_kms_key.secrets.arn, var.shared_secrets_kms_key_arn] },
    { Effect = "Allow", Action = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"], Resource = var.repository.arn }
  ] })
}

resource "aws_iam_role" "origin_authorizer" {
  name                 = "${local.short}-origin-authorizer"
  assume_role_policy   = data.aws_iam_policy_document.lambda_assume.json
  permissions_boundary = var.permissions_boundary_arn
}
resource "aws_iam_role_policy_attachment" "origin_authorizer_logs" {
  role       = aws_iam_role.origin_authorizer.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role" "db_proxy" {
  name                 = "${local.short}-db-proxy"
  assume_role_policy   = data.aws_iam_policy_document.proxy_assume.json
  permissions_boundary = var.permissions_boundary_arn
}
resource "aws_iam_role_policy" "db_proxy_secret" {
  name = "${local.name}-db-proxy-secret"
  role = aws_iam_role.db_proxy.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = aws_secretsmanager_secret.resolver["db-app"].arn },
    { Effect = "Allow", Action = ["kms:Decrypt"], Resource = aws_kms_key.secrets.arn }
  ] })
}
