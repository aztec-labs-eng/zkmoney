locals {
  full_name = "${var.name_prefix}-${var.name}"

  capacity_strategy = var.is_critical ? [
    { capacity_provider = "FARGATE", base = 0, weight = 1 }
    ] : [
    { capacity_provider = "FARGATE", base = 1, weight = 1 },
    { capacity_provider = "FARGATE_SPOT", base = 0, weight = 4 },
  ]

  # startPeriod sized for slow boots (bridge-relayer recoverIncompleteJobs,
  # registry fetch, Postgres pool warmup). Without it the first probe at 30s
  # fails on cold start.
  default_health_check = {
    command     = ["CMD-SHELL", "wget -qO- http://localhost:${var.container_port}/health || exit 1"]
    interval    = 30
    timeout     = 5
    retries     = 3
    startPeriod = var.container_start_period_seconds
  }
}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/ecs/${local.full_name}"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

# ─── Task IAM role ───────────────────────────────────────────────────────────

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
data "aws_ecs_task_definition" "deployed" {
  count           = var.track_deployed_image ? 1 : 0
  task_definition = local.full_name # family -> latest ACTIVE revision
}

data "aws_ecs_container_definition" "deployed" {
  count           = var.track_deployed_image ? 1 : 0
  task_definition = data.aws_ecs_task_definition.deployed[0].arn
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
    command   = var.command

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

    healthCheck = var.container_health_check == null ? local.default_health_check : var.container_health_check
  }])

  tags = var.tags
}

data "aws_region" "current" {}

# ─── Cloud Map registration ──────────────────────────────────────────────────

resource "aws_service_discovery_service" "this" {
  name = var.name

  dns_config {
    namespace_id   = var.cloudmap_namespace_id
    routing_policy = "MULTIVALUE"

    dns_records {
      type = "A"
      ttl  = 10
    }
  }

  # `failure_threshold` was removed from this resource in AWS provider v6;
  # the only legal value is always 1 server-side. Omitting the block
  # entirely leaves the default in place.

  tags = var.tags
}

# ─── ECS service ─────────────────────────────────────────────────────────────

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

  service_registries {
    registry_arn = aws_service_discovery_service.this.arn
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

  # Singleton-friendly: at desired_count = 1 the rolling update briefly drops
  # the service. For the relayer that means the gateway gets a brief connection
  # error on /sweep — which the SweepPoller's reconcile loop already handles
  # (it retries on next tick). Acceptable cost for not paying ALB pricing on
  # an internal RPC.
  deployment_maximum_percent         = 200
  deployment_minimum_healthy_percent = 0

  enable_execute_command = true

  tags = var.tags
}
