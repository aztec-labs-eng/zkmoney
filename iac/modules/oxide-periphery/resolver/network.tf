locals {
  network = var.network
}

resource "aws_security_group" "gateway" {
  name   = "${local.name}-gateway"
  vpc_id = local.network.vpc_id
}
resource "aws_security_group" "indexer" {
  name   = "${local.name}-indexer"
  vpc_id = local.network.vpc_id
}
resource "aws_security_group" "proxy" {
  name   = "${local.name}-proxy"
  vpc_id = local.network.vpc_id
}
resource "aws_security_group" "db" {
  name   = "${local.name}-db"
  vpc_id = local.network.vpc_id
}
resource "aws_security_group" "valkey" {
  name   = "${local.name}-valkey"
  vpc_id = local.network.vpc_id
}
resource "aws_security_group" "bootstrap" {
  name   = "${local.name}-bootstrap"
  vpc_id = local.network.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "https" {
  for_each          = { gateway = aws_security_group.gateway.id, indexer = aws_security_group.indexer.id, bootstrap = aws_security_group.bootstrap.id }
  security_group_id = each.value
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}
resource "aws_vpc_security_group_egress_rule" "app_proxy" {
  for_each                     = { gateway = aws_security_group.gateway.id, indexer = aws_security_group.indexer.id }
  security_group_id            = each.value
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.proxy.id
}
resource "aws_vpc_security_group_ingress_rule" "proxy_app" {
  for_each                     = { gateway = aws_security_group.gateway.id, indexer = aws_security_group.indexer.id }
  security_group_id            = aws_security_group.proxy.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = each.value
}
resource "aws_vpc_security_group_egress_rule" "proxy_db" {
  security_group_id            = aws_security_group.proxy.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.db.id
}
resource "aws_vpc_security_group_ingress_rule" "db_proxy" {
  security_group_id            = aws_security_group.db.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.proxy.id
}
resource "aws_vpc_security_group_egress_rule" "bootstrap_db" {
  count                        = var.bootstrap_enabled ? 1 : 0
  security_group_id            = aws_security_group.bootstrap.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.db.id
}
resource "aws_vpc_security_group_ingress_rule" "db_bootstrap" {
  count                        = var.bootstrap_enabled ? 1 : 0
  security_group_id            = aws_security_group.db.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.bootstrap.id
}
resource "aws_vpc_security_group_egress_rule" "gateway_valkey" {
  security_group_id            = aws_security_group.gateway.id
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = aws_security_group.valkey.id
}
resource "aws_vpc_security_group_ingress_rule" "valkey_gateway" {
  security_group_id            = aws_security_group.valkey.id
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = aws_security_group.gateway.id
}

resource "aws_vpc_security_group_egress_rule" "otel_collector" {
  for_each                     = { gateway = aws_security_group.gateway.id }
  security_group_id            = each.value
  referenced_security_group_id = var.otel_collector.security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 4318
  to_port                      = 4318
}
