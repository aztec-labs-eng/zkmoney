# Remote state. The bucket must be created out-of-band before `terraform init`
# (chicken-and-egg). See iac/README.md "Bootstrap order". Locking uses S3
# native conditional writes (use_lockfile) — no DynamoDB table needed.
#
# DNS is account-level, not per-tier: one zk.money zone serves every tier
# (dev.zk.money, staging records, prod apex), so its state lives in the
# untiered account bucket rather than under any tier's state.
terraform {
  backend "s3" {
    bucket       = "obsidion-tfstate"
    key          = "iac/dns/terraform.tfstate"
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}
