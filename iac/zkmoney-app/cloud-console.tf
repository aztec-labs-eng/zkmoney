# Checked-in settings for this tier's cloud-console reader (modules/app-tier/modules/cloud-console-reader), so that
# CI and iac/scripts/tf.sh, which pass only -var environment, plan the same reader. README.md describes the overrides.

locals {
  # The console ECS task role (`terraform output -raw task_role_arn` in the cloud-console repository's
  # infra/console). While null, these settings create no reader. Set it only after the role exists: IAM rejects a
  # trust policy that names a missing role.
  cloud_console_task_role_arn = null

  # Proposed identifiers, not read from a deployed reader. Before setting the ARN, replace a tier's values with
  # those of its existing reader, if it has one. A tier set to null gets no reader from these settings.
  cloud_console_reader_settings = {
    staging = {
      parameter_name            = "/cloud-console-reader/staging/zkmoney-api"
      console_environment_id    = "staging"
      console_environment_label = "Staging"
    }
    prod = {
      parameter_name            = "/cloud-console-reader/production/zkmoney-api"
      console_environment_id    = "production"
      console_environment_label = "Production"
    }
  }

  cloud_console_reader_default = (
    local.cloud_console_task_role_arn == null || local.cloud_console_reader_settings[var.environment] == null ? null :
    merge(local.cloud_console_reader_settings[var.environment], { console_task_role_arn = local.cloud_console_task_role_arn })
  )

  cloud_console_reader = (
    !var.cloud_console_reader_enabled ? null :
    var.cloud_console_reader != null ? var.cloud_console_reader : local.cloud_console_reader_default
  )
}
