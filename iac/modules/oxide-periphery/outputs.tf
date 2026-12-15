output "image_repositories" {
  description = "ECR repository URL of each service image."
  value       = merge({ for name, image in module.image : name => image.url }, { "l1-observer" = aws_ecr_repository.l1_observer.repository_url })
}

output "shared_secret_arns" {
  description = "Shared secret containers, keyed by their env.json ref. An operator writes their values."
  value       = local.shared_secret_arns
}

output "otel_collector" { value = local.otel_collector }

output "resolver" {
  description = "The resolver's outputs, as oxide's resolver foundation and runtime roots gave them."
  value       = one(module.resolver[*])
}

output "relayers" {
  description = "Each relayer's outputs, as oxide's relayer foundation and runtime roots gave them."
  value       = module.relayer
}

output "l1_observer" {
  description = "The observer's substrate and function."
  value       = merge(module.l1_observer, module.observer)
}

output "observer" {
  description = "The observer's function alone. Its release record waits for this, not for the substrate's alarms and dashboard."
  value       = module.observer
}
