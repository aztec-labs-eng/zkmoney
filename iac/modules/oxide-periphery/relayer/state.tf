resource "terraform_data" "input_guardrails" {
  input = local.network.vpc_id
  lifecycle {
    precondition {
      condition     = contains(keys(local.relayer_host_ami_ids), var.aws_region)
      error_message = "No reviewed relayer host AMI is pinned for ${var.aws_region}; review and pin a regional AMI before deploying there."
    }
  }
}
