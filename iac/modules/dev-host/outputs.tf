output "instance_id" {
  description = "EC2 instance ID. Wire into the OIDC role's ssm:SendCommand resource ARN and into the GH Actions DEV_INSTANCE_ID variable."
  value       = aws_instance.this.id
}

output "public_ip" {
  description = "Stable public IP (EIP). Use as the CloudFront origin domain (or via public_dns) once PR 10 lands."
  value       = aws_eip.this.public_ip
}

output "public_dns" {
  description = "Public DNS hostname for the EIP-bound instance."
  value       = aws_instance.this.public_dns
}

output "eip_allocation_id" {
  description = "Allocation ID of the EIP. Useful if a future change recycles the instance and needs to re-associate."
  value       = aws_eip.this.id
}

output "security_group_id" {
  value = aws_security_group.this.id
}

output "iam_role_arn" {
  description = "ARN of the host's instance role. Useful for cross-account scoping or debugging IAM."
  value       = aws_iam_role.this.arn
}

output "iam_role_name" {
  description = "Name of the host's instance role. Attach extra inline policies (e.g. DynamoDB access for compose services) to this role from the env layer."
  value       = aws_iam_role.this.name
}

output "data_volume_id" {
  description = "EBS volume ID for the persistent data volume (mounted at /mnt/data, used as Docker's data-root). Survives instance replacement; back up via EBS snapshot before any destructive operation."
  value       = aws_ebs_volume.data.id
}
