variable "name_prefix" {
  description = "Environment-scoped prefix for the alert topic, alarms, and encryption key."
  type        = string
}

variable "dashboard_name" {
  description = "CloudWatch dashboard name. Required when create_dashboard is true."
  type        = string
  default     = null

  validation {
    condition     = !var.create_dashboard || var.dashboard_name != null
    error_message = "dashboard_name is required when create_dashboard is true."
  }
}

variable "create_dashboard" {
  description = "Whether this regional alarm set owns a CloudWatch dashboard."
  type        = bool
  default     = true
}

variable "dashboard_widgets" {
  description = "CloudWatch widgets placed after the active-alarm summary."
  type        = any
  default     = []
}

variable "dashboard_alarm_arns" {
  description = "Alarms owned elsewhere, such as a us-east-1 edge set, listed in this dashboard's alarm widget."
  type        = list(string)
  default     = []
}

variable "actions_enabled" {
  description = "Publish alarm and recovery transitions to the alert topic."
  type        = bool
  default     = false
}

variable "notification_topic_arn" {
  description = "Existing SNS topic ARN for alarm and RDS-event delivery. Null uses the module-owned topic; the module-owned topic remains in place when overridden so transport cutovers do not destroy it."
  type        = string
  default     = null
}

variable "notify_recovery" {
  description = "Publish OK transitions when actions are enabled."
  type        = bool
  default     = true
}

variable "alarms" {
  description = "Metric alarms keyed by a stable, environment-independent slug."
  type = map(object({
    description         = string
    namespace           = optional(string)
    metric_name         = optional(string)
    dimensions          = optional(map(string), {})
    statistic           = optional(string, "Sum")
    extended_statistic  = optional(string)
    comparison_operator = string
    threshold           = number
    period              = number
    evaluation_periods  = number
    datapoints_to_alarm = optional(number)
    treat_missing_data  = optional(string, "notBreaching")
    unit                = optional(string)
    severity            = string
    service             = string
    runbook_url         = optional(string, "")
    metric_queries = optional(list(object({
      id          = string
      expression  = optional(string)
      label       = optional(string)
      return_data = optional(bool, true)
      metric = optional(object({
        namespace   = string
        metric_name = string
        dimensions  = optional(map(string), {})
        period      = number
        stat        = string
        unit        = optional(string)
      }))
    })), [])
  }))
  default = {}

  validation {
    condition     = alltrue([for alarm in values(var.alarms) : contains(["critical", "warning"], alarm.severity)])
    error_message = "Every alarm severity must be critical or warning."
  }

  validation {
    condition = alltrue([
      for alarm in values(var.alarms) :
      (length(alarm.metric_queries) == 0 && alarm.namespace != null && alarm.metric_name != null) ||
      (length(alarm.metric_queries) > 0 && alarm.namespace == null && alarm.metric_name == null)
    ])
    error_message = "Every alarm must define either one metric or metric_queries, never both."
  }
}

variable "log_metric_filters" {
  description = "Low-cardinality metrics extracted from structured application logs."
  type = map(object({
    log_group_name = string
    pattern        = string
    namespace      = string
    metric_name    = string
    value          = optional(string, "1")
    default_value  = optional(number)
    unit           = optional(string, "Count")
  }))
  default = {}
}

variable "rds_event_subscriptions" {
  description = "RDS instance events forwarded to the alert topic, keyed by a stable slug. Enabled together with actions_enabled."
  type = map(object({
    source_ids       = list(string)
    event_categories = list(string)
  }))
  default = {}
}

variable "tags" {
  description = "Tags applied to observability resources."
  type        = map(string)
  default     = {}
}
