output "role_arn" {
  description = "Reader role the console task role assumes. The console task role needs sts:AssumeRole on it."
  value       = aws_iam_role.reader.arn
}

output "parameter_arn" {
  value = local.parameter_arn
}

output "kms_key_arn" {
  value = aws_kms_key.reader.arn
}

output "kms_key_alias" {
  description = "Key id for the operator's put-parameter call."
  value       = aws_kms_alias.reader.name
}

output "registry_entry" {
  description = "Provider-owned fields of this database's console ENVIRONMENTS entry. The console owner adds enabled."
  value = {
    id                = var.console_environment_id
    label             = var.console_environment_label
    reportEnvironment = var.report_environment
    region            = local.region
    parameter         = var.parameter_name
    roleArn           = aws_iam_role.reader.arn
  }
}
