mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-1a", "us-east-1b"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
}
mock_provider "aws" {
  alias = "us_east_1"
  mock_data "aws_wafv2_managed_rule_group" {
    defaults = { rules = [{ name = "SizeRestrictions_BODY" }] }
  }
}

variables {
  environment          = "staging"
  expected_account_ids = {}
  api_domain           = ""
  cdn_domain           = ""
  site_domain          = ""
  web_domain           = ""
  preview_domain       = ""
  invite_domain        = ""
}

run "staging_disabled" {
  command = plan
  assert {
    condition     = aws_scheduler_schedule.facts[0].state == "DISABLED" && length(aws_cloudwatch_metric_alarm.facts_missing_success) == 0
    error_message = "An intermediate deployment must keep the schedule and absence detection inactive."
  }
  assert {
    condition     = aws_scheduler_schedule.facts[0].schedule_expression == "rate(1 hour)" && jsondecode(aws_scheduler_schedule.facts[0].target[0].input).lcwTask == "lcw.facts-forward" && length(jsondecode(aws_scheduler_schedule.facts[0].target[0].input).argv) == 0
    error_message = "Hourly runs must reuse the normal task without resetting cursors."
  }
  assert {
    condition     = aws_lambda_function.facts[0].timeout == 300 && aws_lambda_function.facts[0].handler == "index.handler" && aws_lambda_function.facts[0].environment[0].variables.FACTS_SSM_REGION == "eu-west-2" && aws_lambda_function.facts[0].environment[0].variables.CAMPAIGN_ENV == "staging"
    error_message = "The worker must use the runtime contract and explicit cross-region SSM configuration."
  }
  assert {
    condition     = length(local.facts_parameter_arns) == 4 && alltrue([for arn in local.facts_parameter_arns : strcontains(arn, ":ssm:eu-west-2:123456789012:parameter/obsidion/staging/zkmoney-api/") && !strcontains(arn, "PRODUCTION")])
    error_message = "SSM reads must be restricted to the four selected staging settings."
  }
  assert {
    condition     = length(aws_sqs_queue.facts_failure) == 2 && aws_lambda_function_event_invoke_config.facts[0].maximum_retry_attempts == 2 && aws_scheduler_schedule.facts[0].target[0].retry_policy[0].maximum_retry_attempts == 2
    error_message = "Delivery and execution need separate destinations and bounded retries."
  }
  assert {
    condition     = alltrue([for alarm in aws_cloudwatch_metric_alarm.facts_failure : !alarm.actions_enabled]) && length(aws_cloudwatch_log_metric_filter.facts_stream) == 8
    error_message = "Default alarms detect without claiming notifications, and every stream has counts."
  }
}

run "production_disabled" {
  command = plan
  variables { environment = "prod" }
  assert {
    condition     = aws_lambda_function.facts[0].function_name == "launch-campaign-facts-prod" && aws_lambda_function.facts[0].environment[0].variables.CAMPAIGN_ENV == "prod" && aws_scheduler_schedule.facts[0].state == "DISABLED"
    error_message = "Production needs its own inactive worker and schedule."
  }
  assert {
    condition     = alltrue([for arn in local.facts_parameter_arns : strcontains(arn, "/obsidion/prod/zkmoney-api/") && !strcontains(arn, "STAGING")])
    error_message = "Production must not read staging settings."
  }
}

run "ready_activation" {
  command = plan
  variables { facts_schedule_enabled = true }
  assert {
    condition     = aws_scheduler_schedule.facts[0].state == "ENABLED" && length(aws_cloudwatch_metric_alarm.facts_missing_success) == 1 && aws_cloudwatch_metric_alarm.facts_missing_success[0].evaluation_periods == 2
    error_message = "Activation must also enable the two-hour live-run heartbeat alarm."
  }
}

run "dev_opt_in" {
  command = plan
  variables { environment = "dev" }
  assert {
    condition     = length(aws_lambda_function.facts) == 0 && length(aws_scheduler_schedule.facts) == 0
    error_message = "Dev must not forward automatically by default."
  }
}

run "adopted_schedule" {
  command = plan
  variables {
    facts_schedule_name    = "existing-hourly-facts"
    facts_schedule_group   = "default"
    facts_schedule_enabled = true
  }
  assert {
    condition     = aws_scheduler_schedule.facts[0].name == "existing-hourly-facts" && aws_scheduler_schedule.facts[0].group_name == "default" && aws_scheduler_schedule.facts[0].state == "ENABLED"
    error_message = "Adopted schedules keep their name, group and live state."
  }
  assert {
    condition     = length(aws_scheduler_schedule_group.facts) == 0 && strcontains(aws_iam_role.facts_scheduler[0].assume_role_policy, "schedule-group/default")
    error_message = "A group outside the worker name stays unmanaged and still scopes the scheduler role."
  }
}

run "adopted_schedule_in_worker_group" {
  command = plan
  variables {
    facts_schedule_name  = "existing-hourly-facts"
    facts_schedule_group = "launch-campaign-facts-staging"
  }
  assert {
    condition     = length(aws_scheduler_schedule_group.facts) == 1 && aws_scheduler_schedule.facts[0].group_name == "launch-campaign-facts-staging" && aws_scheduler_schedule.facts[0].state == "DISABLED"
    error_message = "The worker-named group stays managed and adoption without a live state pauses."
  }
}

run "paused_after_activation" {
  command = plan
  variables {
    facts_schedule_enabled      = false
    facts_absence_alarm_enabled = true
  }
  assert {
    condition     = aws_scheduler_schedule.facts[0].state == "DISABLED" && length(aws_cloudwatch_metric_alarm.facts_missing_success) == 1 && output.facts_absence_alarm_enabled
    error_message = "A paused previously active worker must retain missing-success detection during a failed deployment."
  }
}
