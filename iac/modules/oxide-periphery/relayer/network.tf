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
  egress {
    from_port       = 4318
    to_port         = 4318
    protocol        = "tcp"
    security_groups = [var.otel_collector.security_group_id]
  }
  tags = { Name = "${local.name}-host" }
}

# The collector rule was a separate resource, which an inline egress list removes on every apply. The inline rule above
# now holds it, so the old resource leaves the state without revoking the rule.
removed {
  from = aws_vpc_security_group_egress_rule.relayer_to_otel_collector
  lifecycle {
    destroy = false
  }
}
