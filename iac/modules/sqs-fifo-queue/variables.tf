variable "name" {
  description = "Queue name prefix. Module appends `.fifo` (and `-dlq.fifo` for the DLQ) — required by SQS for FIFO queues."
  type        = string
}

variable "visibility_timeout_seconds" {
  description = "How long a received message is hidden from other consumers. Set roughly to max expected processing time × 1.5. Default 60s suits short HTTP-out workloads (Mailgun call)."
  type        = number
  default     = 60
}

variable "retention_seconds" {
  description = "How long unconsumed messages stay in the main queue before being discarded. Max 14 days."
  type        = number
  default     = 345600 # 4 days
}

variable "dlq_retention_seconds" {
  description = "How long messages stay in the DLQ. Longer than the main queue — gives ops time to investigate."
  type        = number
  default     = 1209600 # 14 days
}

variable "max_receive_count" {
  description = "Receive attempts before a message is moved to the DLQ. 3 is sane for transient HTTP failures."
  type        = number
  default     = 3
}

variable "tags" {
  type    = map(string)
  default = {}
}
