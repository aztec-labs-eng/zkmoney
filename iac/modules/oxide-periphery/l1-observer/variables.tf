variable "account_id" {
  type = string
}

variable "deployment_env_name" {
  type = string
}

variable "target" {
  description = "The wallet target. Resource, alarm and dashboard names follow it; metric filters keep deployment_env_name."
  type        = string
}

variable "kms_key_arn" {
  type = string
}

variable "ssm_prefix" {
  description = "SSM prefix of the environment, <ssmRoot>/<env>. The event state parameter and the Aztec node URL parameters are under it."
  type        = string
}

variable "region" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "l1_rpc_secret_arn" {
  description = "Secret that holds the L1 RPC URL for this observer. The root passes oxide/<env>/shared/l1-metrics-rpc-url."
  type        = string
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "alarm_sns_topic_arn" {
  description = "SNS topic the observer alarms notify. The root passes its alerts topic."
  type        = string
  default     = ""
}

variable "migration_subsidy_low_tokens" {
  description = "Migration subsidy balance of a label, in tokens, below which the migration subsidy alarm is active."
  type        = number
}

variable "fpc_funder_bounty_tokens" {
  description = "FPC funder caller bounty, in tokens, at or above which a conversion is clearly profitable for a caller."
  type        = number
}

variable "fpc_funder_bounty_minutes" {
  description = "Minutes the FPC funder bounty must stay at or above the threshold before the stuck alarm is active."
  type        = number

  validation {
    condition     = var.fpc_funder_bounty_minutes >= 5 && var.fpc_funder_bounty_minutes <= 180 && var.fpc_funder_bounty_minutes % 5 == 0
    error_message = "fpc_funder_bounty_minutes must be a multiple of 5 from 5 to 180: the observer reports every 5 minutes, and a Metrics Insights alarm evaluates at most 3 hours of data."
  }
}

variable "token_symbols" {
  description = "Token symbols, as the observer publishes them, that get the token balance alarms. The module creates the token alarms once for each symbol. Empty creates the Metrics Insights token alarms once, unfiltered, and skips the escrow-drop alarm."
  type        = list(string)
  default     = []
}

variable "escrow_drop_alarm_tokens" {
  description = "Drop in portal escrow, in tokens, from one hour to the next that makes the escrow-drop alarm active."
  type        = number
}

variable "missing_alarm_minutes" {
  description = "Minutes without observer metrics that make the stopped-observer alarm active."
  type        = number
}

variable "lambda_error_alarm_count" {
  description = "Observer Lambda errors within 15 minutes that make the error alarm active."
  type        = number
}

variable "aztec_node_api_key_secret_arn" {
  description = "Secrets Manager ARN of the Aztec node API key the observer sends as x-api-key."
  type        = string
}

variable "check_failure_count" {
  description = "Failed observer checks, within the failure window, that make the check alarm active. One run counts once per check that fails."
  type        = number
  default     = 2
}

variable "check_failure_minutes" {
  description = "Window, in minutes, in which the failed observer checks are counted for the check alarm."
  type        = number
  default     = 30
}

variable "relay_balance_low_tokens" {
  description = "Relay balance of a label's ClaimFPC in the relay ledger, in AZTEC, below which the relay balance alarm is active. The default is two days of relay spend at recent traffic, 1,400 AZTEC a day. The ledger holds the max cost of each request until its claim, at most 500 AZTEC for one request, so a balance below the default can run out within two days."
  type        = number
  default     = 2800
}

variable "fee_juice_low_tokens" {
  description = "Fee juice of a label's ClaimFPC, in AZTEC, below which the fee juice alarm is active. The default is three days of fees at recent traffic, 390 AZTEC a day, and two daily releases of the funder's 600 AZTEC cap. The ClaimFPC is seeded with 5,000."
  type        = number
  default     = 1200
}

variable "fee_pool_low_tokens" {
  description = "FeePool balance of a label, in AZTEC, below which the FeePool alarm is active. The default is two weeks of fee juice and relays at recent traffic, 1,790 AZTEC a day. The FeePool holds 130,000 at launch."
  type        = number
  default     = 25000
}

variable "funder_ending_seconds" {
  description = "Time left of a FeePool funder's allowance, in seconds, below which the funder alarm is active. The default is 14 days, the notice that the FeePool owner gets to append the funder's next term. The time left also ends when the funder has not pulled for its idle timeout, so the value must stay below the idle timeout of each funder, less the longest time between two of its pulls."
  type        = number
  default     = 1209600
}

variable "relay_request_stuck_seconds" {
  description = "Age of the oldest pending relay request that needs no proof, in seconds, above which the stuck request alarm is active. The default is one hour: a relayer runs such a request once its L2 block is proposed."
  type        = number
  default     = 3600
}

variable "permissions_boundary_arn" {
  description = "Permissions boundary of every IAM role here. Null leaves the roles without one."
  type        = string
  default     = null
}
