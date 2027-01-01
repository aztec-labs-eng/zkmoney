resource "aws_security_group" "relayer" {
  name   = "${local.name}-host"
  vpc_id = var.network.vpc_id
  tags   = { Name = "${local.name}-host" }
}

resource "aws_vpc_security_group_egress_rule" "relayer_internet" {
  for_each = toset([for port in var.egress_tcp_ports : tostring(port)])

  security_group_id = aws_security_group.relayer.id
  ip_protocol       = "tcp"
  from_port         = tonumber(each.key)
  to_port           = tonumber(each.key)
  cidr_ipv4         = "0.0.0.0/0"
}

locals {
  # The prover node's RPC and admin ports, which only the unit's relayer reaches.
  prover_ports = var.prover == null ? {} : { rpc = 8080, admin = 8880 }
}

resource "aws_vpc_security_group_egress_rule" "relayer_to_prover" {
  for_each = local.prover_ports

  security_group_id            = aws_security_group.relayer.id
  ip_protocol                  = "tcp"
  from_port                    = each.value
  to_port                      = each.value
  referenced_security_group_id = aws_security_group.prover[0].id
}

resource "aws_security_group" "prover" {
  count = var.prover == null ? 0 : 1

  name   = "${local.name}-prover"
  vpc_id = var.network.vpc_id
  tags   = { Name = "${local.name}-prover" }
}

resource "aws_vpc_security_group_ingress_rule" "prover_from_relayer" {
  for_each = local.prover_ports

  security_group_id            = aws_security_group.prover[0].id
  ip_protocol                  = "tcp"
  from_port                    = each.value
  to_port                      = each.value
  referenced_security_group_id = aws_security_group.relayer.id
}

# The node dials its peers on any port, over TCP and UDP.
resource "aws_vpc_security_group_egress_rule" "prover_internet" {
  count = var.prover == null ? 0 : 1

  security_group_id = aws_security_group.prover[0].id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}
