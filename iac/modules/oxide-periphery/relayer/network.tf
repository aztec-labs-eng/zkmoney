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
  dynamic "egress" {
    for_each = var.otel_collector == null ? [] : [var.otel_collector.security_group_id]
    content {
      from_port       = 4318
      to_port         = 4318
      protocol        = "tcp"
      security_groups = [egress.value]
    }
  }
  tags = { Name = "${local.name}-host" }
}
