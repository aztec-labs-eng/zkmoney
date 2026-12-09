variable "playground_resolver" {
  description = "Null for a legacy playground, {} for resolver preparation, or the verified contracts and image to start serving."
  type = object({
    runtime = optional(object({
      name_registry_address   = string
      resolver_address        = string
      deposit_token_addresses = set(string)
      operator_address        = string
      source_commit           = string
      image_digest            = string
    }))
  })
  default = null

  validation {
    condition = try(var.playground_resolver.runtime == null, true) || try(
      length(var.playground_resolver.runtime.deposit_token_addresses) > 0 &&
      alltrue([for addr in concat([
        var.playground_resolver.runtime.name_registry_address,
        var.playground_resolver.runtime.resolver_address,
        var.playground_resolver.runtime.operator_address,
        ], tolist(var.playground_resolver.runtime.deposit_token_addresses)) :
        can(regex("^0x[0-9a-fA-F]{40}$", addr)) && addr != "0x0000000000000000000000000000000000000000"
      ]) &&
      can(regex("^[0-9a-f]{40}$", var.playground_resolver.runtime.source_commit)) &&
      can(regex("^sha256:[0-9a-f]{64}$", var.playground_resolver.runtime.image_digest)), false
    )
    error_message = "Resolver runtime needs nonzero L1 addresses, at least one deposit token, a source commit and a sha256 image digest."
  }
}

locals {
  resolver_enabled = var.playground_resolver != null
  resolver_runtime = try(var.playground_resolver.runtime, null)
  resolver_serving = local.resolver_runtime != null
  foundation       = jsondecode(nonsensitive(data.aws_ssm_parameter.foundation.value))
  resolver_name    = "obsidion-plyg-${var.deployment}-resolver-service"
  resolver_host    = "resolver-${var.deployment}.plyg.zk.money"
  resolver_port    = 8081
  resolver_secrets = {
    OXIDE_RESOLVER_PRIVATE_KEY = "${local.prefix}/resolver-service/CIRCUIT_PRIVATE_KEY"
    OXIDE_RESOLVER_DB_URL      = "${local.prefix}/resolver-service/DATABASE_URL"
    OXIDE_RESOLVER_L1_RPC_URL  = "${local.prefix}/common/L1_RPC_URL"
  }
  resolver_secret_arns = {
    for env, path in local.resolver_secrets :
    env => "arn:aws:ssm:${var.aws_region}:${var.aws_account_id}:parameter${path}"
  }
}

resource "random_password" "resolver_origin" {
  count   = local.resolver_enabled ? 1 : 0
  length  = 48
  special = false
}

data "aws_route53_zone" "resolver" {
  count = local.resolver_enabled ? 1 : 0
  name  = "plyg.zk.money"
}

module "resolver_edge" {
  count               = local.resolver_enabled ? 1 : 0
  source              = "../../modules/lib/cloudfront-origin"
  name                = local.resolver_name
  comment             = "Playground resolver (uncached CCIP Read)"
  aliases             = [local.resolver_host]
  acm_certificate_arn = local.foundation.edge_certificate_arn
  origin_domain_name  = local.foundation.core.alb_dns_name
  origin_read_timeout = 55
  origin_custom_headers = [
    { name = "x-origin-verify", value = random_password.resolver_origin[0].result },
  ]
  forward_headers       = ["Host", "CloudFront-Viewer-Address", "Content-Type"]
  cache_ttl             = { min = 0, default = 0, max = 0 }
  disable_error_caching = true
}

resource "aws_route53_record" "resolver" {
  for_each = local.resolver_enabled ? toset(["A", "AAAA"]) : toset([])
  zone_id  = data.aws_route53_zone.resolver[0].zone_id
  name     = local.resolver_host
  type     = each.key
  alias {
    name                   = module.resolver_edge[0].distribution_domain
    zone_id                = module.resolver_edge[0].hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_security_group" "resolver" {
  count       = local.resolver_enabled ? 1 : 0
  name_prefix = "${local.resolver_name}-"
  description = "Resolver HTTP ingress from the ALB only"
  vpc_id      = local.foundation.core.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "resolver_alb" {
  count                        = local.resolver_enabled ? 1 : 0
  security_group_id            = aws_security_group.resolver[0].id
  referenced_security_group_id = local.foundation.core.alb_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = local.resolver_port
  to_port                      = local.resolver_port
}

resource "aws_vpc_security_group_ingress_rule" "resolver_rds" {
  count                        = local.resolver_enabled ? 1 : 0
  security_group_id            = local.foundation.core.rds_security_group_id
  referenced_security_group_id = aws_security_group.resolver[0].id
  ip_protocol                  = "tcp"
  from_port                    = local.foundation.core.rds_port
  to_port                      = local.foundation.core.rds_port
}

resource "aws_vpc_security_group_egress_rule" "resolver" {
  for_each = local.resolver_enabled ? toset(["https", "postgres"]) : toset([])

  security_group_id            = aws_security_group.resolver[0].id
  ip_protocol                  = "tcp"
  from_port                    = each.key == "https" ? 443 : local.foundation.core.rds_port
  to_port                      = each.key == "https" ? 443 : local.foundation.core.rds_port
  cidr_ipv4                    = each.key == "https" ? "0.0.0.0/0" : null
  referenced_security_group_id = each.key == "postgres" ? local.foundation.core.rds_security_group_id : null
}

resource "aws_lb_target_group" "resolver" {
  count       = local.resolver_enabled ? 1 : 0
  name        = "obsidion-plyg-${var.deployment}-resolver"
  vpc_id      = local.foundation.core.vpc_id
  port        = local.resolver_port
  protocol    = "HTTP"
  target_type = "ip"

  deregistration_delay = 0
  health_check {
    path    = "/health"
    matcher = "200"
  }
}

resource "aws_lb_listener_rule" "resolver" {
  count        = local.resolver_enabled ? 1 : 0
  listener_arn = local.foundation.core.alb_https_listener_arn
  # The legacy app uses [1000, 48999]. Keep its priorities unchanged.
  priority = 1 + (floor((var.deployment_listener_priority - 1000) / 2) % 999)

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.resolver[0].arn
  }
  condition {
    host_header { values = [local.resolver_host] }
  }
  condition {
    http_header {
      http_header_name = "x-origin-verify"
      values           = [random_password.resolver_origin[0].result]
    }
  }
}

resource "aws_cloudwatch_log_group" "resolver" {
  count             = local.resolver_enabled ? 1 : 0
  name              = "/ecs/${local.resolver_name}"
  retention_in_days = 7
}

resource "aws_iam_role" "resolver_execution" {
  count = local.resolver_enabled ? 1 : 0
  name  = "${local.resolver_name}-execution"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "ecs-tasks.amazonaws.com" } }]
  })
}

resource "aws_iam_role_policy_attachment" "resolver_execution" {
  count      = local.resolver_enabled ? 1 : 0
  role       = aws_iam_role.resolver_execution[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "resolver_secrets" {
  count = local.resolver_enabled ? 1 : 0
  statement {
    actions   = ["ssm:GetParameters"]
    resources = values(local.resolver_secret_arns)
  }
  statement {
    actions   = ["kms:Decrypt"]
    resources = ["arn:aws:kms:${var.aws_region}:${var.aws_account_id}:key/*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:PARAMETER_ARN"
      values   = values(local.resolver_secret_arns)
    }
  }
}

resource "aws_iam_role_policy" "resolver_secrets" {
  count  = local.resolver_enabled ? 1 : 0
  name   = "parameters"
  role   = aws_iam_role.resolver_execution[0].id
  policy = data.aws_iam_policy_document.resolver_secrets[0].json
}

data "aws_ecr_image" "resolver" {
  count           = local.resolver_serving ? 1 : 0
  repository_name = split("/", local.foundation.ecr_url)[1]
  image_tag       = "resolver-service-${local.resolver_runtime.source_commit}"

  lifecycle {
    postcondition {
      condition     = self.image_digest == local.resolver_runtime.image_digest
      error_message = "The resolver image digest does not match the release's immutable source tag."
    }
  }
}

resource "aws_ecs_task_definition" "resolver" {
  count                    = local.resolver_serving ? 1 : 0
  family                   = local.resolver_name
  cpu                      = 1024
  memory                   = 4096
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  execution_role_arn       = aws_iam_role.resolver_execution[0].arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }

  container_definitions = jsonencode([{
    name         = "resolver-service"
    image        = "${local.foundation.ecr_url}@${data.aws_ecr_image.resolver[0].image_digest}"
    essential    = true
    portMappings = [{ containerPort = local.resolver_port, protocol = "tcp" }]
    environment = [for name, value in {
      LOG_JSON                             = "1"
      OXIDE_RESOLVER_MODE                  = "local"
      OXIDE_RESOLVER_PROXY_KIND            = "cloudfront"
      OXIDE_RESOLVER_HTTP_HOST             = "0.0.0.0"
      OXIDE_RESOLVER_HTTP_PORT             = tostring(local.resolver_port)
      OXIDE_RESOLVER_REDIS_URL             = "memory:"
      OXIDE_RESOLVER_PROVER_THREADS        = "1"
      OXIDE_RESOLVER_OPERATOR_ID           = "plyg-${var.deployment}"
      OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS = local.resolver_runtime.name_registry_address
      OXIDE_RESOLVER_ADDRESS               = local.resolver_runtime.resolver_address
      OXIDE_RESOLVER_DEPOSIT_TOKENS        = join(",", sort(tolist(local.resolver_runtime.deposit_token_addresses)))
    } : { name = name, value = value }]
    secrets = [for name, arn in local.resolver_secret_arns : { name = name, valueFrom = arn }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.resolver[0].name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "resolver-service"
      }
    }
    healthCheck = {
      command     = ["CMD", "node", "-e", "fetch('http://127.0.0.1:${local.resolver_port}/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 30
    }
  }])
}

resource "aws_ecs_service" "resolver" {
  count                              = local.resolver_serving ? 1 : 0
  name                               = local.resolver_name
  cluster                            = local.foundation.core.ecs_cluster_arn
  task_definition                    = aws_ecs_task_definition.resolver[0].arn
  launch_type                        = "FARGATE"
  desired_count                      = 1
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  availability_zone_rebalancing      = "DISABLED"
  health_check_grace_period_seconds  = 60
  wait_for_steady_state              = true

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = local.foundation.core.private_subnet_ids
    security_groups  = [aws_security_group.resolver[0].id]
    assign_public_ip = false
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.resolver[0].arn
    container_name   = "resolver-service"
    container_port   = local.resolver_port
  }

  depends_on = [
    aws_lb_listener_rule.resolver,
    aws_iam_role_policy_attachment.resolver_execution,
    aws_iam_role_policy.resolver_secrets,
    aws_vpc_security_group_ingress_rule.resolver_alb,
    aws_vpc_security_group_ingress_rule.resolver_rds,
    aws_vpc_security_group_egress_rule.resolver,
  ]
}

locals {
  resolver_public_url = "https://${local.resolver_host}"
  resolver_runtime_output = local.resolver_serving ? merge(local.resolver_runtime, {
    public_url          = local.resolver_public_url
    operator_id         = "plyg-${var.deployment}"
    cluster_arn         = local.foundation.core.ecs_cluster_arn
    service_name        = aws_ecs_service.resolver[0].name
    task_definition_arn = aws_ecs_task_definition.resolver[0].arn
  }) : null
}

output "resolver_public_url" {
  value = local.resolver_enabled ? local.resolver_public_url : null
}

output "resolver_runtime" {
  description = "Intended runtime for publication tooling to verify against the serving ECS task and CCIP endpoint."
  value       = local.resolver_runtime_output
}
