terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  backend "s3" {
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region              = "eu-west-2"
  allowed_account_ids = ["482881544723"]
  default_tags {
    tags = {
      env        = "staging"
      project    = "obsidion-wallet"
      managedBy  = "terraform"
      generation = var.generation
    }
  }
}

locals {
  name   = "account-gen-${var.generation}"
  host   = "${local.name}.staging.zk.money"
  schema = "account_${replace(var.generation, "-", "_")}"
}

resource "terraform_data" "ownership" {
  input = {
    generation = var.generation
    schema     = local.schema
    host       = local.host
  }
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/ecs/${local.name}"
  retention_in_days = 14
}

resource "aws_iam_role" "api" {
  name = "${local.name}-task"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "ecs-tasks.amazonaws.com" } }]
  })
}

resource "aws_iam_role_policy" "api" {
  role = aws_iam_role.api.id
  name = "runtime"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"], Resource = var.bootstrap.runtime_secret_arns },
      { Effect = "Allow", Action = ["kms:Sign", "kms:GetPublicKey"], Resource = [var.bootstrap.domain_owner_key_arn] },
      { Effect = "Allow", Action = ["kms:Decrypt"], Resource = ["*"], Condition = { StringEquals = { "kms:ViaService" = "ssm.eu-west-2.amazonaws.com" } } }
    ]
  })
}

resource "aws_ecs_task_definition" "candidate" {
  family                   = local.name
  cpu                      = "512"
  memory                   = "2048"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  execution_role_arn       = var.bootstrap.execution_role_arn
  task_role_arn            = aws_iam_role.api.arn
  skip_destroy             = true

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }

  container_definitions = jsonencode([{
    name         = "account-service"
    image        = var.image
    essential    = true
    portMappings = [{ containerPort = 5060, protocol = "tcp" }]
    environment = [for k, v in {
      ACCOUNT_API_IMAGE                            = var.image
      PORT                                         = "5060"
      OBSIDION_SECRETS_SOURCE                      = "aws"
      OBSIDION_TIER                                = "staging"
      AWS_REGION                                   = "eu-west-2"
      ENABLED_SERVICES                             = "domain"
      NETWORK                                      = "testnet"
      CONFIG_PROFILE_URL                           = "https://cdn.staging.zk.money/profiles/staging-gen-${var.generation}.json"
      CONFIG_EXPECTED_PROFILE_ID                   = "staging-gen-${var.generation}"
      CONFIG_PROFILE_SHA256                        = var.profile_sha256
      CONFIG_VERSION                               = var.profile_version
      ACCOUNT_DATABASE_SCHEMA                      = local.schema
      IS_TEST_MODE                                 = "true"
      ALLOW_TEST_MODE                              = "true"
      ACCOUNT_REGISTRATION_FEE                     = var.registration_fee
      ACCOUNT_REGISTRATION_MIN                     = var.registration_min
      ACCOUNT_WAIVED_REGISTRATION_FEE              = var.registration_fee
      ACCOUNT_WAIVED_REGISTRATION_MIN              = var.registration_min
      ACCOUNT_FREE_WAIVER_MAX                      = "0"
      ACCOUNT_RESERVATION_HOLD_SECONDS             = "1296000"
      ALLOW_RAW_KEYS                               = "false"
      OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN       = var.bootstrap.domain_owner_key_arn
      OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS = "1209600"
    } : { name = k, value = v }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.api.name
        awslogs-region        = "eu-west-2"
        awslogs-stream-prefix = "account-service"
      }
    }
    healthCheck = {
      command     = ["CMD-SHELL", "wget -qO- http://localhost:5060/health || exit 1"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 120
    }
  }])

  depends_on = [aws_iam_role_policy.api]
}

resource "aws_lb_target_group" "api" {
  name                 = "account-gen-${substr(sha256(var.generation), 0, 16)}"
  port                 = 5060
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.bootstrap.vpc_id
  deregistration_delay = 30
  health_check {
    enabled             = true
    path                = "/health"
    matcher             = "200"
    interval            = 30
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_listener_rule" "api" {
  listener_arn = var.bootstrap.listener_arn
  priority     = var.listener_priority
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
  condition {
    host_header { values = [local.host] }
  }
  condition {
    http_header {
      http_header_name = "x-origin-verify"
      values           = [var.origin_verify_secret]
    }
  }
}

resource "aws_ecs_service" "api" {
  count           = var.active_task_definition == null ? 0 : 1
  name            = local.name
  cluster         = var.bootstrap.cluster_arn
  task_definition = var.active_task_definition
  desired_count   = 1
  launch_type     = "FARGATE"
  network_configuration {
    subnets          = var.bootstrap.subnet_ids
    security_groups  = [var.bootstrap.security_group_id]
    assign_public_ip = false
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "account-service"
    container_port   = 5060
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = false
  }
  deployment_maximum_percent         = 200
  deployment_minimum_healthy_percent = 100
  health_check_grace_period_seconds  = 180
  wait_for_steady_state              = true
  depends_on                         = [aws_lb_listener_rule.api]
  lifecycle {
    precondition {
      condition     = startswith(var.active_task_definition, "arn:aws:ecs:eu-west-2:482881544723:task-definition/${local.name}:")
      error_message = "Activate only a task revision from this generation."
    }
  }
}
