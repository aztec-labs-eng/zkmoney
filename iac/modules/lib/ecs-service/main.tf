locals {
  full_name = "${var.name_prefix}-${var.name}"

  # Capacity-provider strategy:
  # - critical services run all replicas on FARGATE (stable, no reclaim risk).
  # - everything else: 1 baseline replica on FARGATE, additional replicas on FARGATE_SPOT.
  #   With desired_count >= 2 + multi-AZ, a Spot reclaim is invisible behind the ALB.
  capacity_strategy = var.is_critical ? [
    { capacity_provider = "FARGATE", base = 0, weight = 1 }
    ] : [
    { capacity_provider = "FARGATE", base = 1, weight = 1 },
    { capacity_provider = "FARGATE_SPOT", base = 0, weight = 4 },
  ]
}

# ─── Logs ────────────────────────────────────────────────────────────────────

resource "aws_cloudwatch_log_group" "this" {
  name              = "/ecs/${local.full_name}"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

# ─── Task IAM role ───────────────────────────────────────────────────────────
# Application-runtime IAM. Scoped to this service's runtime secret only;
# the shared execution role handles ECR pulls and log writes separately.

data "aws_iam_policy_document" "task_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "task" {
  name               = "${local.full_name}-task"
  assume_role_policy = data.aws_iam_policy_document.task_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "task" {
  statement {
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:DescribeParameters",
    ]
    resources = var.runtime_secret_arns
  }

  # SecureString parameters are KMS-encrypted. The principal needs explicit
  # kms:Decrypt to read; ViaService scopes the permission to SSM-mediated
  # decrypts only so this isn't a blanket KMS grant.
  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringLike"
      variable = "kms:ViaService"
      values   = ["ssm.*.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "${local.full_name}-task"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}

# ─── Task definition ─────────────────────────────────────────────────────────


# Image source-of-truth split: CI roll jobs own the image (new revisions
# registered outside Terraform); Terraform owns the rest of the task
# definition. Reading the deployed image back means applies never regress
# the service to a stale var.image pin.
#
# The image is the one the service runs, not the family's latest revision: a
# roll registers its revision before the migration and the rollout, so when
# either fails the latest revision is an image that never ran.
data "aws_ecs_service" "deployed" {
  count        = var.track_deployed_image ? 1 : 0
  cluster_arn  = var.ecs_cluster_arn
  service_name = local.full_name
}

data "aws_ecs_container_definition" "deployed" {
  count           = var.track_deployed_image ? 1 : 0
  task_definition = data.aws_ecs_service.deployed[0].task_definition
  container_name  = var.name
}

locals {
  effective_image = var.track_deployed_image ? data.aws_ecs_container_definition.deployed[0].image : var.image
}

resource "aws_ecs_task_definition" "this" {
  family                   = local.full_name
  cpu                      = var.cpu
  memory                   = var.memory
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]

  execution_role_arn = var.ecs_task_execution_role_arn
  task_role_arn      = aws_iam_role.task.arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }

  container_definitions = jsonencode([{
    name      = var.name
    image     = local.effective_image
    essential = true

    portMappings = [{
      containerPort = var.container_port
      protocol      = "tcp"
    }]

    environment = [for k, v in var.env : { name = k, value = v }]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this.name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = var.name
      }
    }

    # startPeriod sized for slow boots (PXE init, registry fetch,
    # bridge-relayer's recoverIncompleteJobs). Kept aligned with
    # health_check_grace_period_seconds below.
    healthCheck = {
      command     = ["CMD-SHELL", "wget -qO- http://localhost:${var.container_port}${var.healthcheck_path} || exit 1"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = var.container_start_period_seconds
    }
  }])

  tags = var.tags
}

data "aws_region" "current" {}

# ─── ALB target group + listener rule ────────────────────────────────────────

resource "aws_lb_target_group" "this" {
  name        = length(local.full_name) <= 32 ? local.full_name : "${substr(local.full_name, 0, 23)}-${substr(sha256(local.full_name), 0, 8)}"
  port        = var.container_port
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id

  deregistration_delay = var.deregistration_delay_seconds

  health_check {
    enabled             = true
    path                = var.healthcheck_path
    port                = "traffic-port"
    protocol            = "HTTP"
    matcher             = "200"
    interval            = 30
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }

  tags = var.tags
}

resource "aws_lb_listener_rule" "this" {
  listener_arn = var.alb_https_listener_arn
  priority     = var.listener_rule.priority

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this.arn
  }

  dynamic "condition" {
    for_each = length(var.listener_rule.host_headers) > 0 ? [1] : []
    content {
      host_header { values = var.listener_rule.host_headers }
    }
  }

  dynamic "condition" {
    for_each = length(var.listener_rule.path_patterns) > 0 ? [1] : []
    content {
      path_pattern { values = var.listener_rule.path_patterns }
    }
  }

  # Origin lockdown: only traffic carrying the CloudFront-injected shared secret
  # is routed. Without it a request matches no rule → the listener's 404.
  dynamic "condition" {
    for_each = var.origin_verify_secret == "" ? [] : [1]
    content {
      http_header {
        http_header_name = "x-origin-verify"
        values           = [var.origin_verify_secret]
      }
    }
  }

  tags = var.tags
}

# ─── ECS service ─────────────────────────────────────────────────────────────

# Optional Cloud Map registration so a
# public ALB-fronted service can ALSO be reachable at <name>.<namespace>
# by VPC-internal consumers, without hopping through CloudFront + the edge.
resource "aws_service_discovery_service" "this" {
  count = var.cloudmap_namespace_id == null ? 0 : 1
  name  = var.name

  dns_config {
    namespace_id   = var.cloudmap_namespace_id
    routing_policy = "MULTIVALUE"

    dns_records {
      type = "A"
      ttl  = 10
    }
  }
}

resource "aws_ecs_service" "this" {
  name            = local.full_name
  cluster         = var.ecs_cluster_arn
  task_definition = aws_ecs_task_definition.this.arn
  desired_count   = var.desired_count

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = [var.ecs_tasks_security_group_id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.this.arn
    container_name   = var.name
    container_port   = var.container_port
  }

  dynamic "service_registries" {
    for_each = aws_service_discovery_service.this
    content {
      registry_arn = service_registries.value.arn
    }
  }

  dynamic "capacity_provider_strategy" {
    for_each = local.capacity_strategy
    content {
      capacity_provider = capacity_provider_strategy.value.capacity_provider
      base              = capacity_provider_strategy.value.base
      weight            = capacity_provider_strategy.value.weight
    }
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  deployment_maximum_percent         = 200
  deployment_minimum_healthy_percent = 100

  # Sized for slow-boot services (PXE init, registry fetch, bridge-relayer
  # recoverIncompleteJobs). Container startPeriod (default 120s) + ALB
  # healthy_threshold (2) × interval (30s) = ~180s worst case, fits comfortably.
  health_check_grace_period_seconds = var.health_check_grace_period_seconds

  enable_execute_command = true

  lifecycle {
    # desired_count is managed by App Auto Scaling once it kicks in.
    ignore_changes = [desired_count]
  }

  depends_on = [aws_lb_listener_rule.this]

  tags = var.tags
}

# ─── Autoscaling ─────────────────────────────────────────────────────────────

resource "aws_appautoscaling_target" "this" {
  service_namespace  = "ecs"
  resource_id        = "service/${split("/", var.ecs_cluster_arn)[1]}/${aws_ecs_service.this.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = var.autoscale.min
  max_capacity       = var.autoscale.max
}

moved {
  from = aws_appautoscaling_policy.cpu
  to   = aws_appautoscaling_policy.cpu[0]
}

resource "aws_appautoscaling_policy" "cpu" {
  count = var.autoscale.cpu_policy_enabled ? 1 : 0

  name               = "${local.full_name}-cpu"
  service_namespace  = aws_appautoscaling_target.this.service_namespace
  resource_id        = aws_appautoscaling_target.this.resource_id
  scalable_dimension = aws_appautoscaling_target.this.scalable_dimension
  policy_type        = "TargetTrackingScaling"

  target_tracking_scaling_policy_configuration {
    target_value = var.autoscale.target_cpu
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
  }
}
