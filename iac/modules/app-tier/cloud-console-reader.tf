# Reader identity for the cloud-console (modules/cloud-console-reader). Network access from the
# console to RDS is not part of this module.

module "cloud_console_reader" {
  count  = var.cloud_console_reader == null ? 0 : 1
  source = "./modules/cloud-console-reader"

  name_prefix               = local.name_prefix
  console_task_role_arn     = var.cloud_console_reader.console_task_role_arn
  parameter_name            = var.cloud_console_reader.parameter_name
  console_environment_id    = var.cloud_console_reader.console_environment_id
  console_environment_label = var.cloud_console_reader.console_environment_label
  report_environment        = { staging = "staging", prod = "production" }[var.env]
}
