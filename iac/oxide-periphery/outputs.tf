output "etherplan_backend" {
  description = "Etherplan's AWS backend config for this environment, less `confirmations` and `scope`, which the deployer's backend file sets."
  value = {
    kind      = "aws"
    region    = var.aws_region
    tableName = aws_dynamodb_table.etherplan.name
    bucket    = aws_s3_bucket.this["etherplan"].id
    kmsKeyId  = aws_kms_key.etherplan.arn
  }
}

output "records_bucket" {
  description = "Private bucket for the records the Oxide periphery's deployer publishes."
  value       = aws_s3_bucket.this["records"].id
}
