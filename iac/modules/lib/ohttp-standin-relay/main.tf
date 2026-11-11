# The OHTTP stand-in relay, payjoin's ohttp-relay, for an AWS account apart from the tiers'. See
# README.md. The relay has no body cap, upstream timeout or path rules, so the ALB and its WAF hold
# them.

locals {
  count = var.enabled ? 1 : 0
  port  = 3000
  azs   = slice(data.aws_availability_zones.available.names, 0, 2)
}

data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_region" "current" {}

# ─── Network: the ALB in public subnets, the tasks behind one NAT ────────────
# One NAT address, kept while the relay is off, so every tier's gateway allow-list
# (ohttp_gateway_relay_egress_cidrs) names it before an emergency.

resource "aws_vpc" "this" {
  count                = local.count
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = merge(var.tags, { Name = var.name_prefix })
}

resource "aws_internet_gateway" "this" {
  count  = local.count
  vpc_id = aws_vpc.this[0].id
  tags   = var.tags
}

resource "aws_subnet" "public" {
  count             = var.enabled ? length(local.azs) : 0
  vpc_id            = aws_vpc.this[0].id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index)
  tags              = merge(var.tags, { Name = "${var.name_prefix}-public-${local.azs[count.index]}" })
}

resource "aws_subnet" "private" {
  count             = var.enabled ? length(local.azs) : 0
  vpc_id            = aws_vpc.this[0].id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, 10 + count.index)
  tags              = merge(var.tags, { Name = "${var.name_prefix}-private-${local.azs[count.index]}" })
}

resource "aws_eip" "egress" {
  domain = "vpc"
  tags   = merge(var.tags, { Name = "${var.name_prefix}-egress" })

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_nat_gateway" "this" {
  count         = local.count
  allocation_id = aws_eip.egress.id
  subnet_id     = aws_subnet.public[0].id
  tags          = var.tags
  depends_on    = [aws_internet_gateway.this]
}

resource "aws_route_table" "public" {
  count  = local.count
  vpc_id = aws_vpc.this[0].id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this[0].id
  }
  tags = var.tags
}

resource "aws_route_table" "private" {
  count  = local.count
  vpc_id = aws_vpc.this[0].id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.this[0].id
  }
  tags = var.tags
}

resource "aws_route_table_association" "public" {
  count          = length(aws_subnet.public)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public[0].id
}

resource "aws_route_table_association" "private" {
  count          = length(aws_subnet.private)
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[0].id
}

resource "aws_security_group" "alb" {
  count       = local.count
  name        = "${var.name_prefix}-alb"
  description = "HTTPS from anywhere"
  vpc_id      = aws_vpc.this[0].id
  tags        = var.tags
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  count             = local.count
  security_group_id = aws_security_group.alb[0].id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "alb_to_tasks" {
  count                        = local.count
  security_group_id            = aws_security_group.alb[0].id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
  referenced_security_group_id = aws_security_group.tasks[0].id
}

resource "aws_security_group" "tasks" {
  count       = local.count
  name        = "${var.name_prefix}-tasks"
  description = "The relay: in from the ALB, out over HTTPS (gateway, ECR, logs)"
  vpc_id      = aws_vpc.this[0].id
  tags        = var.tags
}

resource "aws_vpc_security_group_ingress_rule" "tasks_from_alb" {
  count                        = local.count
  security_group_id            = aws_security_group.tasks[0].id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
  referenced_security_group_id = aws_security_group.alb[0].id
}

resource "aws_vpc_security_group_egress_rule" "tasks_https" {
  count             = local.count
  security_group_id = aws_security_group.tasks[0].id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

# ─── ALB ──────────────────────────────────────────────────────────────────────

# No access logs: they would record client IP addresses.
resource "aws_lb" "this" {
  count                      = local.count
  name                       = var.name_prefix
  load_balancer_type         = "application"
  internal                   = false
  security_groups            = [aws_security_group.alb[0].id]
  subnets                    = aws_subnet.public[*].id
  idle_timeout               = var.idle_timeout_seconds
  drop_invalid_header_fields = true
  tags                       = var.tags
}

resource "aws_lb_target_group" "this" {
  count       = local.count
  name        = var.name_prefix
  port        = local.port
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.this[0].id

  deregistration_delay = var.idle_timeout_seconds

  health_check {
    path    = "/health"
    matcher = "200"
  }
  tags = var.tags
}

resource "aws_lb_listener" "https" {
  count             = local.count
  load_balancer_arn = aws_lb.this[0].arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this[0].arn
  }
  tags = var.tags
}

# ─── WAF: the relay's path, method and body rules ────────────────────────────

resource "aws_wafv2_web_acl" "this" {
  count = local.count
  name  = var.name_prefix
  scope = "REGIONAL"

  default_action {
    allow {}
  }

  rule {
    name     = "RootPostAndPreflightOnly"
    priority = 0
    action {
      block {}
    }
    statement {
      not_statement {
        statement {
          and_statement {
            statement {
              byte_match_statement {
                search_string         = "/"
                positional_constraint = "EXACTLY"
                field_to_match {
                  uri_path {}
                }
                text_transformation {
                  priority = 0
                  type     = "NONE"
                }
              }
            }
            statement {
              regex_match_statement {
                regex_string = "^(POST|OPTIONS)$"
                field_to_match {
                  method {}
                }
                text_transformation {
                  priority = 0
                  type     = "NONE"
                }
              }
            }
          }
        }
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-root-only"
      sampled_requests_enabled   = false
    }
  }

  # A POST must declare its length, and under 5,000,000 bytes: a chunked body could be any size.
  rule {
    name     = "BodyCap"
    priority = 1
    action {
      block {}
    }
    statement {
      and_statement {
        statement {
          byte_match_statement {
            search_string         = "POST"
            positional_constraint = "EXACTLY"
            field_to_match {
              method {}
            }
            text_transformation {
              priority = 0
              type     = "NONE"
            }
          }
        }
        statement {
          not_statement {
            statement {
              regex_match_statement {
                regex_string = "^0*[0-4]?[0-9]{1,6}$"
                field_to_match {
                  single_header {
                    name = "content-length"
                  }
                }
                text_transformation {
                  priority = 0
                  type     = "NONE"
                }
              }
            }
          }
        }
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-body-cap"
      sampled_requests_enabled   = false
    }
  }

  # The one hop that sees client IPs: one IP must not spend the gateway's shared rate budget.
  rule {
    name     = "PerIpRate"
    priority = 2
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit                 = var.rate_limit_per_ip_per_5min
        aggregate_key_type    = "IP"
        evaluation_window_sec = 300
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-per-ip-rate"
      sampled_requests_enabled   = false
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name_prefix}-overall"
    sampled_requests_enabled   = false
  }

  tags = var.tags
}

resource "aws_wafv2_web_acl_association" "this" {
  count        = local.count
  resource_arn = aws_lb.this[0].arn
  web_acl_arn  = aws_wafv2_web_acl.this[0].arn
}

# ─── ECS ──────────────────────────────────────────────────────────────────────

resource "aws_ecs_cluster" "this" {
  count = local.count
  name  = var.name_prefix
  tags  = var.tags
}

resource "aws_cloudwatch_log_group" "this" {
  count             = local.count
  name              = "/ecs/${var.name_prefix}-ohttp-relay"
  retention_in_days = 7
  tags              = var.tags
}

data "aws_iam_policy_document" "task_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "execution" {
  count              = local.count
  name               = "${var.name_prefix}-execution"
  assume_role_policy = data.aws_iam_policy_document.task_assume.json
  tags               = var.tags
}

resource "aws_iam_role_policy_attachment" "execution" {
  count      = local.count
  role       = aws_iam_role.execution[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# No task role: the relay calls no AWS API.
resource "aws_ecs_task_definition" "this" {
  count                    = local.count
  family                   = "${var.name_prefix}-ohttp-relay"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution[0].arn

  container_definitions = jsonencode([{
    name         = "ohttp-relay"
    image        = var.image
    essential    = true
    portMappings = [{ containerPort = local.port, protocol = "tcp" }]
    environment = [
      { name = "PORT", value = tostring(local.port) },
      { name = "GATEWAY_ORIGIN", value = var.gateway_origin },
      # Its info spans name the request; warn keeps them out of the log.
      { name = "RUST_LOG", value = "warn" },
    ]
    readonlyRootFilesystem = true
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this[0].name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = "ohttp-relay"
      }
    }
  }])
  tags = var.tags
}

resource "aws_ecs_service" "this" {
  count           = local.count
  name            = "ohttp-relay"
  cluster         = aws_ecs_cluster.this[0].id
  task_definition = aws_ecs_task_definition.this[0].arn
  desired_count   = var.desired_count
  launch_type     = "FARGATE"

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.tasks[0].id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.this[0].arn
    container_name   = "ohttp-relay"
    container_port   = local.port
  }

  depends_on = [aws_lb_listener.https]
  tags       = var.tags
}
