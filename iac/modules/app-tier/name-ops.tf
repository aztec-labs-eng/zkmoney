# Private, directly invoked operator Lambda. It has no URL or event source; a protected GitHub
# environment assumes a narrow OIDC role, updates this function to the exact next SHA, then invokes
# one validated batch.
locals {
  name_ops_database_url_parameter = "/obsidion/${var.env}/name-ops/DATABASE_URL"
  name_ops_database_url_arn       = "arn:aws:ssm:${var.aws_region}:*:parameter${local.name_ops_database_url_parameter}"
}

resource "aws_security_group" "name_ops" {
  name        = "${local.name_prefix}-name-ops"
  description = "Private name-ops Lambda"
  vpc_id      = module.core.vpc_id

  egress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [module.core.rds_security_group_id]
  }

  tags = { Name = "${local.name_prefix}-name-ops" }
}

resource "aws_vpc_security_group_ingress_rule" "rds_ingress_from_name_ops" {
  security_group_id            = module.core.rds_security_group_id
  referenced_security_group_id = aws_security_group.name_ops.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from the private name-ops Lambda"
}

module "name_ops" {
  source = "../lib/lambda-function"

  name                 = "${local.name_prefix}-name-ops"
  zip_path             = var.name_ops_lambda_zip_path
  handler              = "index.handler"
  runtime              = "nodejs22.x"
  memory_mb            = 512
  timeout_seconds      = 60
  reserved_concurrency = 1

  env = {
    OBSIDION_TIER                   = var.env
    NETWORK                         = var.l2_network
    CONFIG_PROFILE_URL              = local.config_profile_url
    CONFIG_EXPECTED_PROFILE_ID      = var.config_expected_profile_id
    NAME_OPS_DATABASE_URL_PARAMETER = local.name_ops_database_url_parameter
  }

  subnet_ids         = module.core.private_subnet_ids
  security_group_ids = [aws_security_group.name_ops.id]
  tags               = { component = "name-ops" }
}

data "aws_iam_policy_document" "name_ops_database_parameter" {
  statement {
    actions   = ["ssm:GetParameter"]
    resources = [local.name_ops_database_url_arn]
  }

  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringLike"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
    condition {
      test     = "StringLike"
      variable = "kms:EncryptionContext:PARAMETER_ARN"
      values   = [local.name_ops_database_url_arn]
    }
  }
}

resource "aws_iam_role_policy" "name_ops_database_parameter" {
  name   = "database-parameter"
  role   = module.name_ops.role_name
  policy = data.aws_iam_policy_document.name_ops_database_parameter.json
}
