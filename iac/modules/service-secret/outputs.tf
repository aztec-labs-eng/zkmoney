output "path_prefix" {
  description = "Path prefix shared by every parameter this module creates. Use as input to `aws ssm get-parameters-by-path` and to construct lambda env vars."
  value       = "/obsidion/${var.env}/${var.service}/"
}

output "arn_pattern" {
  description = "Wildcarded ARN suitable for IAM `Resource` scoping — matches every parameter under this service's path."
  value       = "arn:aws:ssm:${data.aws_region.current.region}:*:parameter/obsidion/${var.env}/${var.service}/*"
}

output "parameter_arns" {
  description = "Map of key to exact parameter ARN. Use when granting per-key IAM is preferred over the wildcard ARN pattern."
  value       = { for k, p in aws_ssm_parameter.this : k => p.arn }
}

output "parameter_names" {
  description = "Map of key to parameter name (e.g. `/obsidion/dev/bridge-relayer/RELAYER_PRIVATE_KEY`)."
  value       = { for k, p in aws_ssm_parameter.this : k => p.name }
}

output "path_arn" {
  description = "Bare path ARN (no trailing /*). REQUIRED alongside arn_pattern for ssm:GetParametersByPath: ByPath authorizes against the path itself (no trailing slash), which the /* wildcard does not match."
  value       = "arn:aws:ssm:${data.aws_region.current.region}:*:parameter/obsidion/${var.env}/${var.service}"
}
