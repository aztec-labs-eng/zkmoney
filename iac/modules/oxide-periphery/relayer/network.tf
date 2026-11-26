locals {
  network = var.network
}

resource "aws_security_group" "relayer" {
  name   = "${local.name}-host"
  vpc_id = local.network.vpc_id
  dynamic "egress" {
    for_each = var.egress_tcp_ports
    content {
      from_port   = egress.value
      to_port     = egress.value
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }
  tags = { Name = "${local.name}-host" }
}

resource "aws_vpc_security_group_egress_rule" "relayer_to_otel_collector" {
  security_group_id            = aws_security_group.relayer.id
  referenced_security_group_id = var.otel_collector.security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 4318
  to_port                      = 4318
}
