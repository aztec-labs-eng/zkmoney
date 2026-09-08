# Staging and prod can route database traffic through RDS Proxy. The direct security-group path
# remains available for rollback; DATABASE_CONNECTION_MODE selects the active path.

locals {
  rds_proxy_enabled        = local.rds_enabled && coalesce(var.rds_proxy_enabled, var.environment == "staging")
  database_connection_mode = coalesce(var.database_connection_mode, var.environment == "staging" ? "rds-proxy-iam" : "direct")
  db_application_user      = "campaign_app"
  # aws_db_proxy does not expose ResourceId. Its ARN ends in the required prx-* identifier.
  db_proxy_resource_id = local.rds_proxy_enabled ? regex("prx-[^:]+$", aws_db_proxy.campaign[0].arn) : null
}

data "aws_partition" "current" {}

# Metadata exists before the proxy is enabled. An operator writes the username and password;
# Terraform never reads or stores the value.
resource "aws_secretsmanager_secret" "db_proxy_auth" {
  count = local.rds_enabled ? 1 : 0
  name  = "launch-campaign-db-proxy-${var.environment}"

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_iam_role" "db_proxy" {
  count = local.rds_proxy_enabled ? 1 : 0
  name  = "launch-campaign-db-proxy-${var.environment}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "rds.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "db_proxy" {
  count = local.rds_proxy_enabled ? 1 : 0
  name  = "proxy-auth-secret"
  role  = aws_iam_role.db_proxy[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.db_proxy_auth[0].arn
      },
      {
        Effect   = "Allow"
        Action   = "kms:Decrypt"
        Resource = "*"
        Condition = {
          StringEquals = {
            "kms:CallerAccount" = data.aws_caller_identity.current.account_id
            "kms:ViaService"    = "secretsmanager.${local.region}.amazonaws.com"
          }
        }
      },
    ]
  })
}

resource "aws_security_group" "db_proxy" {
  count       = local.rds_proxy_enabled ? 1 : 0
  name        = "launch-campaign-db-proxy-${var.environment}"
  description = "Campaign RDS Proxy: TLS Postgres from the Lambdas only"
  vpc_id      = aws_vpc.campaign[0].id
}

resource "aws_security_group_rule" "db_proxy_from_lambda" {
  count                    = local.rds_proxy_enabled ? 1 : 0
  type                     = "ingress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.db_proxy[0].id
  source_security_group_id = aws_security_group.lambda[0].id
}

resource "aws_security_group_rule" "db_proxy_to_rds" {
  count                    = local.rds_proxy_enabled ? 1 : 0
  type                     = "egress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.db_proxy[0].id
  source_security_group_id = aws_security_group.rds[0].id
}

resource "aws_security_group_rule" "rds_from_db_proxy" {
  count                    = local.rds_proxy_enabled ? 1 : 0
  type                     = "ingress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.rds[0].id
  source_security_group_id = aws_security_group.db_proxy[0].id
}

resource "aws_db_proxy" "campaign" {
  count                  = local.rds_proxy_enabled ? 1 : 0
  name                   = "launch-campaign-${var.environment}"
  engine_family          = "POSTGRESQL"
  role_arn               = aws_iam_role.db_proxy[0].arn
  vpc_subnet_ids         = aws_subnet.private[*].id
  vpc_security_group_ids = [aws_security_group.db_proxy[0].id]
  require_tls            = true
  idle_client_timeout    = 300
  debug_logging          = false

  lifecycle {
    prevent_destroy = true
  }

  auth {
    auth_scheme               = "SECRETS"
    secret_arn                = aws_secretsmanager_secret.db_proxy_auth[0].arn
    iam_auth                  = "REQUIRED"
    client_password_auth_type = "POSTGRES_SCRAM_SHA_256"
  }

  depends_on = [aws_iam_role_policy.db_proxy]
}

resource "aws_db_proxy_default_target_group" "campaign" {
  count         = local.rds_proxy_enabled ? 1 : 0
  db_proxy_name = aws_db_proxy.campaign[0].name

  connection_pool_config {
    max_connections_percent      = 90
    max_idle_connections_percent = 45
    connection_borrow_timeout    = 5
  }
}

resource "aws_db_proxy_target" "campaign" {
  count                  = local.rds_proxy_enabled ? 1 : 0
  db_proxy_name          = aws_db_proxy.campaign[0].name
  target_group_name      = aws_db_proxy_default_target_group.campaign[0].name
  db_instance_identifier = aws_db_instance.campaign[0].identifier
}

resource "aws_iam_role_policy" "api_db_proxy_connect" {
  count = local.rds_proxy_enabled ? 1 : 0
  name  = "db-proxy-connect"
  role  = aws_iam_role.api_lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "rds-db:connect"
      Resource = "arn:${data.aws_partition.current.partition}:rds-db:${local.region}:${data.aws_caller_identity.current.account_id}:dbuser:${local.db_proxy_resource_id}/${local.db_application_user}"
    }]
  })
}

resource "aws_iam_role_policy" "push_db_proxy_connect" {
  count = local.rds_proxy_enabled ? 1 : 0
  name  = "db-proxy-connect"
  role  = aws_iam_role.push_lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "rds-db:connect"
      Resource = "arn:${data.aws_partition.current.partition}:rds-db:${local.region}:${data.aws_caller_identity.current.account_id}:dbuser:${local.db_proxy_resource_id}/${local.db_application_user}"
    }]
  })
}
