# Non-secret outputs on the facts bus (iac/zkmoney-app/ssm-facts.tf), so the Oxide periphery's
# pipeline finds its backend without reading this root's state. The environment's secrets go under
# /obsidion/<tier>/oxide-periphery/<environment>/ instead (iac/secrets/README.md).

locals {
  ssm_facts = {
    "etherplan/table"       = aws_dynamodb_table.etherplan.name
    "etherplan/bucket"      = aws_s3_bucket.this["etherplan"].id
    "etherplan/kms-key-arn" = aws_kms_key.etherplan.arn
    "records/bucket"        = aws_s3_bucket.this["records"].id
  }
}

resource "aws_ssm_parameter" "fact" {
  for_each = local.ssm_facts

  name  = "/obsidion/${local.tier}/facts/oxide-periphery/${var.environment}/${each.key}"
  type  = "String"
  value = each.value
}
