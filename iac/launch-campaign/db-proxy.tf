# RDS Proxy between the Lambdas and Postgres: frozen Lambda environments hold their pg connection
# open between invokes, so DB connections track peak concurrency and a burst can exhaust the
# instance's ~100 slots; the proxy multiplexes them over one small shared server pool. The Lambdas'
# DATABASE_URL points at the proxy; the bastion tunnel and DATABASE_URL_UNPOOLED stay direct.

# Filled out-of-band like the campaign secrets (README's database section):
# {"username":"campaign_app","password":"<APP_PW>"}. The proxy authenticates clients against it
# and dials Postgres with it.
resource "aws_secretsmanager_secret" "db_proxy_auth" {
  count = local.rds_enabled ? 1 : 0
  name  = "launch-campaign-db-proxy-${var.environment}"
}

resource "aws_iam_role" "db_proxy" {
  count = local.rds_enabled ? 1 : 0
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
  count = local.rds_enabled ? 1 : 0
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
        # The auth secret sits under the account's default aws/secretsmanager key.
        Effect    = "Allow"
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = { StringEquals = { "kms:ViaService" = "secretsmanager.${var.aws_region}.amazonaws.com" } }
      },
    ]
  })
}

resource "aws_security_group" "db_proxy" {
  count       = local.rds_enabled ? 1 : 0
  name        = "launch-campaign-db-proxy-${var.environment}"
  description = "Campaign RDS Proxy: 5432 from the Lambdas, 5432 out to Postgres"
  vpc_id      = aws_vpc.campaign[0].id
}

resource "aws_security_group_rule" "db_proxy_from_lambda" {
  count                    = local.rds_enabled ? 1 : 0
  type                     = "ingress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.db_proxy[0].id
  source_security_group_id = aws_security_group.lambda[0].id
}

resource "aws_security_group_rule" "db_proxy_to_rds" {
  count                    = local.rds_enabled ? 1 : 0
  type                     = "egress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.db_proxy[0].id
  source_security_group_id = aws_security_group.rds[0].id
}

resource "aws_security_group_rule" "rds_from_db_proxy" {
  count                    = local.rds_enabled ? 1 : 0
  type                     = "ingress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.rds[0].id
  source_security_group_id = aws_security_group.db_proxy[0].id
}

resource "aws_db_proxy" "campaign" {
  count                  = local.rds_enabled ? 1 : 0
  name                   = "launch-campaign-${var.environment}"
  engine_family          = "POSTGRESQL"
  role_arn               = aws_iam_role.db_proxy[0].arn
  vpc_subnet_ids         = aws_subnet.private[*].id
  vpc_security_group_ids = [aws_security_group.db_proxy[0].id]
  # sslmode=no-verify in DATABASE_URL still negotiates TLS, so nothing regresses to plaintext.
  require_tls = true

  auth {
    auth_scheme               = "SECRETS"
    secret_arn                = aws_secretsmanager_secret.db_proxy_auth[0].arn
    iam_auth                  = "DISABLED"
    client_password_auth_type = "POSTGRES_SCRAM_SHA_256"
  }
}

resource "aws_db_proxy_default_target_group" "campaign" {
  count         = local.rds_enabled ? 1 : 0
  db_proxy_name = aws_db_proxy.campaign[0].name

  connection_pool_config {
    # Headroom for the direct paths (bastion sessions, the migration runner).
    max_connections_percent      = 90
    max_idle_connections_percent = 50
    # Past the API Lambda's 28s timeout a borrowed connection would serve a dead request.
    connection_borrow_timeout = 30
  }
}

resource "aws_db_proxy_target" "campaign" {
  count                  = local.rds_enabled ? 1 : 0
  db_proxy_name          = aws_db_proxy.campaign[0].name
  target_group_name      = aws_db_proxy_default_target_group.campaign[0].name
  db_instance_identifier = aws_db_instance.campaign[0].identifier
}
