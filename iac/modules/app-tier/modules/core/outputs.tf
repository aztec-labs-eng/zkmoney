# ─── VPC ─────────────────────────────────────────────────────────────────────

output "vpc_id" {
  value = aws_vpc.this.id
}

output "vpc_cidr_block" {
  value = aws_vpc.this.cidr_block
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id
}

output "private_subnet_ids" {
  value = aws_subnet.private[*].id
}

output "nat_public_ips" {
  description = "Egress addresses of everything in the private subnets. One per AZ unless single_nat_gateway."
  value       = aws_eip.nat[*].public_ip
}

# ─── ALB ─────────────────────────────────────────────────────────────────────

output "alb_arn" {
  value = aws_lb.this.arn
}

output "alb_arn_suffix" {
  value = aws_lb.this.arn_suffix
}

output "alb_dns_name" {
  description = "Point Route53 / external DNS at this."
  value       = aws_lb.this.dns_name
}

output "alb_zone_id" {
  description = "For Route53 alias records."
  value       = aws_lb.this.zone_id
}

output "alb_https_listener_arn" {
  description = "Per-service modules attach `aws_lb_listener_rule` resources to this ARN."
  value       = aws_lb_listener.https.arn
}

output "alb_security_group_id" {
  value = aws_security_group.alb.id
}

# ─── RDS ─────────────────────────────────────────────────────────────────────

output "rds_endpoint" {
  value = aws_db_instance.this.address
}

output "rds_identifier" {
  value = aws_db_instance.this.identifier
}

output "rds_port" {
  value = aws_db_instance.this.port
}

output "rds_security_group_id" {
  value = aws_security_group.rds.id
}

output "rds_master_secret_arn" {
  description = "Secrets Manager ARN holding the RDS-managed master password. Used by the bootstrap step that creates per-service DBs and roles."
  value       = aws_db_instance.this.master_user_secret[0].secret_arn
}

# ─── ECS ─────────────────────────────────────────────────────────────────────

output "ecs_cluster_arn" {
  value = aws_ecs_cluster.this.arn
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.this.name
}

output "ecs_task_execution_role_arn" {
  value = aws_iam_role.task_execution.arn
}

output "ecs_tasks_security_group_id" {
  description = "Per-service modules attach their services to this SG."
  value       = aws_security_group.ecs_tasks.id
}
