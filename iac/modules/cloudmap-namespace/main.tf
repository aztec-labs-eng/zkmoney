# Private DNS namespace for in-VPC service discovery.
#
# One per tier (e.g. obsidion-staging.local). Internal services register
# under this namespace via the `service_registries` block on aws_ecs_service.
# Callers reach them by name: http://bridge-relayer.obsidion-staging.local:3457
#
# Cloud Map Resolution: ECS keeps the A records in sync with task IPs as
# tasks come and go. With desired_count = 1 there's one A record; on
# replacement Cloud Map updates it within seconds.

resource "aws_service_discovery_private_dns_namespace" "this" {
  name        = var.namespace
  vpc         = var.vpc_id
  description = var.description
  tags        = var.tags
}
