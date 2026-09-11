data "aws_caller_identity" "current" {}
data "aws_ec2_managed_prefix_list" "cloudfront" { name = "com.amazonaws.global.cloudfront.origin-facing" }

locals {
  central_parameter_arns = [for name in ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SESSION_KEYS", "CURSOR_KEY", "ENVIRONMENTS"] : "arn:aws:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter/cloud-console/${name}"]
}

resource "aws_security_group" "alb" {
  name   = "cloud-console-alb"
  vpc_id = var.vpc_id
  ingress {
    from_port       = 443
    to_port         = 443
    protocol        = "tcp"
    prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront.id]
  }
  tags = var.tags
}

resource "aws_security_group" "task" {
  name   = "cloud-console-api"
  vpc_id = var.vpc_id
  ingress {
    from_port       = 8086
    to_port         = 8086
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  dynamic "egress" {
    for_each = toset(var.database_cidrs)
    content {
      from_port   = 5432
      to_port     = 5432
      protocol    = "tcp"
      cidr_blocks = [egress.value]
    }
  }
  tags = var.tags
}

resource "aws_security_group_rule" "alb_to_task" {
  type                     = "egress"
  security_group_id        = aws_security_group.alb.id
  source_security_group_id = aws_security_group.task.id
  from_port                = 8086
  to_port                  = 8086
  protocol                 = "tcp"
}

resource "aws_lb" "this" {
  name               = "cloud-console"
  load_balancer_type = "application"
  internal           = false
  subnets            = var.public_subnet_ids
  security_groups    = [aws_security_group.alb.id]
  # Access logs include OAuth callback query parameters. Use the API's fixed audit events.
  tags = var.tags
}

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
      status_code  = "404"
      message_body = "Not found"
    }
  }
}

resource "aws_ecs_cluster" "this" { name = "cloud-console" }
resource "aws_ecs_cluster_capacity_providers" "this" {
  cluster_name       = aws_ecs_cluster.this.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]
}
resource "aws_ecr_repository" "this" {
  name                 = "cloud-console"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
  tags = var.tags
}
resource "aws_iam_role" "execution" {
  name               = "cloud-console-execution"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { Service = "ecs-tasks.amazonaws.com" }, Action = "sts:AssumeRole" }] })
}
resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}
resource "aws_dynamodb_table" "transactions" {
  name         = "cloud-console-oauth-transactions"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"
  attribute {
    name = "id"
    type = "S"
  }
  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
  server_side_encryption { enabled = true }
  tags = var.tags
}

module "service" {
  source                            = "../lib/ecs-service"
  name                              = "api"
  name_prefix                       = "cloud-console"
  image                             = "${aws_ecr_repository.this.repository_url}:${var.image_tag}"
  container_port                    = 8086
  cpu                               = 256
  memory                            = 512
  desired_count                     = var.deployment_ready ? var.replicas : 0
  autoscale                         = { min = var.deployment_ready ? var.replicas : 0, max = var.deployment_ready ? var.replicas : 0, target_cpu = 70 }
  is_critical                       = true
  vpc_id                            = var.vpc_id
  subnet_ids                        = var.private_subnet_ids
  ecs_cluster_arn                   = aws_ecs_cluster.this.arn
  ecs_task_execution_role_arn       = aws_iam_role.execution.arn
  ecs_tasks_security_group_id       = aws_security_group.task.id
  alb_https_listener_arn            = aws_lb_listener.https.arn
  listener_rule                     = { host_headers = [var.host], priority = 10 }
  origin_verify_secret              = var.origin_verify_secret
  runtime_secret_arns               = concat(local.central_parameter_arns, var.reader_parameter_arns)
  runtime_kms_key_arns              = var.kms_key_arns
  runtime_ssm_actions               = ["ssm:GetParameter", "ssm:GetParameters"]
  healthcheck_path                  = "/health"
  log_retention_days                = 30
  health_check_grace_period_seconds = 60
  container_start_period_seconds    = 30
  env = {
    NODE_ENV                        = "production"
    AWS_REGION                      = var.region
    PORT                            = "8086"
    CLOUD_CONSOLE_ORIGIN            = "https://${var.host}"
    OBSIDION_SECRETS_SOURCE         = "aws"
    CLOUD_CONSOLE_TRANSACTION_TABLE = aws_dynamodb_table.transactions.name
    CLOUD_CONSOLE_STATIC_DIR        = "/app/public"
  }
  tags       = var.tags
  depends_on = [aws_ecs_cluster_capacity_providers.this, aws_iam_role_policy_attachment.execution]
}

resource "aws_iam_role_policy" "transactions" {
  name   = "cloud-console-oauth-transactions"
  role   = module.service.task_role_name
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "dynamodb:PutItem", Resource = aws_dynamodb_table.transactions.arn }] })
}
resource "aws_iam_role_policy" "readers" {
  count  = length(var.reader_role_arns) == 0 ? 0 : 1
  name   = "cloud-console-readers"
  role   = module.service.task_role_name
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Resource = var.reader_role_arns }] })
}

module "edge" {
  source                = "../lib/cloudfront-origin"
  name                  = "cloud-console"
  comment               = "Google-authenticated staff report console"
  origin_domain_name    = aws_lb.this.dns_name
  aliases               = [var.host]
  acm_certificate_arn   = var.edge_certificate_arn
  cache_ttl             = { min = 0, default = 0, max = 0 }
  forward_query_string  = true
  forward_cookies       = true
  forward_headers       = ["Host", "Origin", "Content-Type", "X-CSRF-Token", "Sec-Fetch-Site"]
  origin_custom_headers = [{ name = "x-origin-verify", value = var.origin_verify_secret }]
  tags                  = var.tags
}
resource "aws_route53_record" "host" {
  zone_id = var.zone_id
  name    = var.host
  type    = "A"
  alias {
    name                   = module.edge.distribution_domain
    zone_id                = module.edge.hosted_zone_id
    evaluate_target_health = false
  }
}
