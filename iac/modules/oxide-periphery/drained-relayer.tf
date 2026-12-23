# The oxide-relayers in a target's state, at module.relayer. They serve the wallets that still broadcast L1 operations
# until those operations drain, so this root stops managing them without destroying them (relayer/README.md,
# "Draining oxide-relayers"). Each host needs everything here but its cursor alarm. Delete this file once no target's
# state holds a module.relayer address.

removed {
  from = module.relayer.aws_instance.relayer
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_ebs_volume.state
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_volume_attachment.state
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_ssm_parameter.release
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_iam_role.relayer
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_iam_role_policy_attachment.ssm
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_iam_role_policy.relayer
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_iam_instance_profile.relayer
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_security_group.relayer
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_cloudwatch_log_group.relayer
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_kms_key.secrets
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_kms_alias.secrets
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_secretsmanager_secret.relayer
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.terraform_data.namespace
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.terraform_data.input_guardrails
  lifecycle { destroy = false }
}

# EC2 and the host's own probe feed these three, so they keep watching the host through the drain.
removed {
  from = module.relayer.aws_cloudwatch_metric_alarm.instance
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_cloudwatch_metric_alarm.healthy
  lifecycle { destroy = false }
}
removed {
  from = module.relayer.aws_cloudwatch_metric_alarm.disk_free
  lifecycle { destroy = false }
}

# The collector takes no metric from an oxide-relayer, and missing data breaches this alarm.
removed {
  from = module.relayer.aws_cloudwatch_metric_alarm.cursor_age
  lifecycle { destroy = true }
}
