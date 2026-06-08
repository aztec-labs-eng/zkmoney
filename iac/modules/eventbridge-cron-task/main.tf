# EventBridge-fired one-shot ECS task. Replaces the long-lived ecs-worker
# pattern when the workload is naturally scheduled (cron, periodic sync) and
# does not need a process resident between fires.
#
# Shape:
#   - aws_ecs_task_definition         : same family naming as ecs-worker
#     so the deploy-backend-staging workflow can register new revisions the
#     same way. NO aws_ecs_service — that's the whole point.
#   - aws_iam_role (task)             : SSM read on the task's secret bundle.
#   - aws_iam_role (scheduler)        : ecs:RunTask + iam:PassRole on the
#     task execution + task roles. Trusts scheduler.amazonaws.com only.
#   - aws_scheduler_schedule          : fires ecs:RunTask on the cron
#     expression, targeting the cluster with the task def family. The
#     family resolves to LATEST revision on each fire so deploys take
#     effect on the next tick without touching this module.
#
# The application code must detect ONE_SHOT mode and exit after one
# iteration; otherwise the task runs forever and the next schedule fire
# fails the max_concurrent_runs gate.

locals {
  full_name = "${var.name_prefix}-${var.name}"
  # Strip the trailing :<revision> from the registered task def ARN so the
  # scheduler resolves LATEST on each fire. Workflow registers new
  # revisions; this stays static.
  task_definition_family_arn = replace(aws_ecs_task_definition.this.arn, "/:\\d+$/", "")
}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/ecs/${local.full_name}"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

# ─── Task role (read SSM secrets, decrypt via KMS) ───────────────────────────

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

    environment = [for k, v in var.env : { name = k, value = v }]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this.name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = var.name
      }
    }
  }])

  tags = var.tags
}

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

# ─── Scheduler IAM role ──────────────────────────────────────────────────────
# EventBridge Scheduler assumes this role to call ecs:RunTask. The task's
# own task_role does the application-level IAM (SSM read, KMS decrypt).

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    # Confused-deputy guard: only this AWS account can use the role.
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${local.full_name}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "scheduler" {
  # Run any revision of this task def family. ARN pattern ends in ":*" so
  # newly-registered revisions are covered automatically.
  statement {
    actions   = ["ecs:RunTask"]
    resources = ["${local.task_definition_family_arn}:*"]
  }

  # PassRole on the execution + task roles. ecs:RunTask launches the task
  # under these identities; scheduler needs explicit pass.
  statement {
    actions   = ["iam:PassRole"]
    resources = [var.ecs_task_execution_role_arn, aws_iam_role.task.arn]
    condition {
      test     = "StringLike"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "scheduler" {
  name   = "${local.full_name}-scheduler"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler.json
}

# ─── EventBridge Scheduler ───────────────────────────────────────────────────
# For ECS RunTask, the `target.arn` is the *cluster* ARN; the task def goes
# into `ecs_parameters.task_definition_arn`. Resolving to LATEST means
# deploy-backend-staging's roll step just registers a new revision and the
# next fire picks it up — no scheduler edit needed.

resource "aws_scheduler_schedule" "this" {
  name                         = local.full_name
  schedule_expression          = var.schedule_expression
  schedule_expression_timezone = "UTC"
  state                        = var.schedule_state

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = var.ecs_cluster_arn
    role_arn = aws_iam_role.scheduler.arn

    ecs_parameters {
      task_definition_arn = local.task_definition_family_arn
      task_count          = 1
      launch_type         = "FARGATE"

      network_configuration {
        subnets          = var.subnet_ids
        security_groups  = [var.ecs_tasks_security_group_id]
        assign_public_ip = false
      }
    }

    # If the upstream call fails (rare for ecs:RunTask), don't retry —
    # next-tick retry is the durable path.
    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 60
    }
  }
}
