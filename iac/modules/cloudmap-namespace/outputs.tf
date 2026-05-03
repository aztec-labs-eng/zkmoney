output "id" {
  description = "Pass to ecs-internal-service modules so they register under this namespace."
  value       = aws_service_discovery_private_dns_namespace.this.id
}

output "namespace" {
  description = "DNS suffix. Use to construct internal URLs (e.g. http://<service>.<namespace>:<port>)."
  value       = aws_service_discovery_private_dns_namespace.this.name
}
