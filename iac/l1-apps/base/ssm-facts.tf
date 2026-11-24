# Non-secret outputs on the facts bus (iac/zkmoney-app/ssm-facts.tf), so the L1 apps pipeline finds
# its backend without reading this root's state. Secrets for the environment go under
# /obsidion/<tier>/l1-apps/<environment>/ instead (iac/secrets/README.md).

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

  name  = "/obsidion/${local.tier}/facts/l1-apps/${var.environment}/${each.key}"
  type  = "String"
  value = each.value
}
