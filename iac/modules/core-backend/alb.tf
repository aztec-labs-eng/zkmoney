locals {
  # Prefix list presence gates ingress rules: prefix list → restricted,
  # empty → world-open (bring-up fallback). Mutually exclusive rules.
  alb_ingress_restricted = length(var.alb_ingress_prefix_list_ids) > 0
}

resource "aws_security_group" "alb" {
  name_prefix = "${var.name_prefix}-alb-"
  description = "Public-facing ALB"
  vpc_id      = aws_vpc.this.id

  # World-open ingress — used when alb_ingress_prefix_list_ids is empty.
  dynamic "ingress" {
    for_each = local.alb_ingress_restricted ? [] : [1]
    content {
      description = "HTTPS from anywhere"
      from_port   = 443
      to_port     = 443
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }

  dynamic "ingress" {
    for_each = local.alb_ingress_restricted ? [] : [1]
    content {
      description = "HTTP redirect to HTTPS"
      from_port   = 80
      to_port     = 80
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }

  # 443 only: prefix-list rules count against the SG quota by entry count
  # (~55 for CloudFront), and CloudFront only dials 443 (https-only
  # origins). HTTP redirect only serves world-open mode.
  dynamic "ingress" {
    for_each = local.alb_ingress_restricted ? [1] : []
    content {
      description     = "HTTPS from supplied prefix lists"
      from_port       = 443
      to_port         = 443
      protocol        = "tcp"
      prefix_list_ids = var.alb_ingress_prefix_list_ids
    }
  }

  egress {
    description = "Egress to anywhere (target groups in private subnets)"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-alb-sg" })

  lifecycle { create_before_destroy = true }
}

resource "aws_lb" "this" {
  name               = "${var.name_prefix}-alb"
  load_balancer_type = "application"
  internal           = false
  security_groups    = [aws_security_group.alb.id]
  subnets            = aws_subnet.public[*].id

  idle_timeout               = var.alb_idle_timeout_seconds
  drop_invalid_header_fields = true

  dynamic "access_logs" {
    for_each = var.alb_logs_bucket == null ? [] : [1]
    content {
      bucket  = var.alb_logs_bucket
      prefix  = var.name_prefix
      enabled = true
    }
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-alb" })
}

# HTTP to HTTPS redirect.
resource "aws_lb_listener" "http_redirect" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

# HTTPS listener — the per-service modules attach `aws_lb_listener_rule`
# resources to this listener's ARN.
resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.this.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.alb_certificate_arn

  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      message_body = "not found"
      status_code  = "404"
    }
  }
}
