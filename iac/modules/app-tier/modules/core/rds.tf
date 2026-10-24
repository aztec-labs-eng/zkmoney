resource "aws_db_subnet_group" "this" {
  name       = "${var.name_prefix}-db"
  subnet_ids = aws_subnet.private[*].id
  tags       = merge(var.tags, { Name = "${var.name_prefix}-db-subnet-group" })
}

resource "aws_security_group" "rds" {
  name_prefix = "${var.name_prefix}-rds-"
  description = "Postgres - ingress only from ECS task ENIs"
  vpc_id      = aws_vpc.this.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-rds-sg" })

  lifecycle { create_before_destroy = true }
}

# Ingress from the shared ECS task SG. Separate rule to avoid the circular
# dep (ECS SG references RDS SG and vice versa).
resource "aws_vpc_security_group_ingress_rule" "rds_ingress_from_tasks" {
  security_group_id            = aws_security_group.rds.id
  referenced_security_group_id = aws_security_group.ecs_tasks.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from ECS tasks"
}

resource "aws_db_parameter_group" "this" {
  name        = "${var.name_prefix}-pg16"
  family      = "postgres16"
  description = "Postgres 16 params for ${var.name_prefix}"

  parameter {
    name  = "log_min_duration_statement"
    value = "500"
  }

  parameter {
    name  = "log_connections"
    value = "1"
  }

  tags = var.tags
}

resource "aws_db_instance" "this" {
  identifier = "${var.name_prefix}-db"

  engine                = "postgres"
  engine_version        = var.db_engine_version
  instance_class        = var.db_instance_class
  allocated_storage     = var.db_allocated_storage_gb
  max_allocated_storage = var.db_max_allocated_storage_gb
  storage_type          = "gp3"
  storage_encrypted     = true

  # RDS-managed master password — auto-rotated, lives in Secrets Manager,
  # never hits TF state. Per-service DBs and roles are created out-of-band
  # against this master; see README "What it deliberately does NOT create".
  username                    = var.db_master_username
  manage_master_user_password = true

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.rds.id]
  parameter_group_name   = aws_db_parameter_group.this.name

  multi_az                = var.db_multi_az
  apply_immediately       = var.db_apply_immediately
  backup_retention_period = var.db_backup_retention_days
  backup_window           = "03:00-04:00"
  maintenance_window      = "sun:04:00-sun:05:00"

  auto_minor_version_upgrade = true
  deletion_protection        = var.db_deletion_protection
  skip_final_snapshot        = var.db_skip_final_snapshot
  final_snapshot_identifier  = var.db_skip_final_snapshot ? null : "${var.name_prefix}-db-final-${formatdate("YYYYMMDD-hhmmss", timestamp())}"

  performance_insights_enabled          = var.db_monitoring_enabled
  performance_insights_retention_period = var.db_monitoring_enabled ? 7 : null

  enabled_cloudwatch_logs_exports = var.db_monitoring_enabled ? ["postgresql"] : []

  tags = merge(var.tags, { Name = "${var.name_prefix}-db" })

  lifecycle {
    # `final_snapshot_identifier` uses `timestamp()` which churns every plan;
    # ignore so plans stay clean. The identifier only matters at destroy time.
    ignore_changes = [final_snapshot_identifier]
  }
}
