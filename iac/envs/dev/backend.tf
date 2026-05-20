# Remote state. The bucket must be created out-of-band before `terraform init`
# (chicken-and-egg). See iac/README.md "Bootstrap order". Locking uses S3
# native conditional writes (use_lockfile) — no DynamoDB table needed.
terraform {
  backend "s3" {
    bucket       = "obsidion-tfstate-dev-latest"
    key          = "iac/dev/terraform.tfstate"
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}
