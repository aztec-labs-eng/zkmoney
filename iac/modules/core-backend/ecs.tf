resource "aws_ecs_cluster" "this" {
  name = "${var.name_prefix}-cluster"

  setting {
    name  = "containerInsights"
    value = var.ecs_enable_container_insights ? "enabled" : "disabled"
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-cluster" })
}

resource "aws_ecs_cluster_capacity_providers" "this" {
  cluster_name       = aws_ecs_cluster.this.name
  capacity_providers = var.ecs_enable_fargate_spot ? ["FARGATE", "FARGATE_SPOT"] : ["FARGATE"]

  default_capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
    base              = 1
  }
}

# Shared task ENI security group. The per-service modules attach their tasks
# to this SG, then add per-service rules (e.g. ALB to task port) as separate
# `aws_vpc_security_group_ingress_rule` resources keyed on the service.
resource "aws_security_group" "ecs_tasks" {
  name_prefix = "${var.name_prefix}-tasks-"
  description = "ECS task ENIs"
  vpc_id      = aws_vpc.this.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-tasks-sg" })

  lifecycle { create_before_destroy = true }
}

# Ingress from ALB on any task port — security boundary is the ALB itself.
resource "aws_vpc_security_group_ingress_rule" "tasks_ingress_from_alb" {
  security_group_id            = aws_security_group.ecs_tasks.id
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = 0
  to_port                      = 65535
  description                  = "Any TCP from ALB"
}

# Task-to-task traffic — the Cloud Map private-DNS calls (ens-gateway and
# its poller → bridge-relayer:3457). Without this self-reference those
# connections time out at the ENI; the ALB rule above only covers
# ALB-originated traffic. 
resource "aws_vpc_security_group_ingress_rule" "tasks_ingress_self" {
  security_group_id            = aws_security_group.ecs_tasks.id
  referenced_security_group_id = aws_security_group.ecs_tasks.id
  ip_protocol                  = "tcp"
  from_port                    = 0
  to_port                      = 65535
  description                  = "Any TCP between ECS tasks (Cloud Map internal calls)"
}

# ─── Task execution role ─────────────────────────────────────────────────────
# Used by the ECS agent to pull images, write logs, and resolve secret
# references in the task definition. Per-task IAM (the *task role*, used by
# the application code at runtime) is created in each service module so its
# scope is per-service, not shared.

data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "task_execution" {
  name               = "${var.name_prefix}-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

resource "aws_iam_role_policy_attachment" "task_execution_managed" {
  role       = aws_iam_role.task_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Allow the execution role to resolve `secrets` blocks in task definitions
# (so service env vars can be SSM Parameter Store ARNs). ECS resolves these
# pre-launch using the execution role; the application's task role gets its
# own narrower ssm:GetParameter per service for runtime SDK calls.
data "aws_iam_policy_document" "task_execution_secrets" {
  statement {
    actions = ["ssm:GetParameters"]
    resources = [
      "arn:aws:ssm:${data.aws_region.current.region}:*:parameter/obsidion/*",
    ]
  }

  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${data.aws_region.current.region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "task_execution_secrets" {
  name   = "${var.name_prefix}-ecs-execution-secrets"
  role   = aws_iam_role.task_execution.id
  policy = data.aws_iam_policy_document.task_execution_secrets.json
}
