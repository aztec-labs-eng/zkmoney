# Remote state. The bucket + lock table must be created out-of-band before
# `terraform init` (chicken-and-egg). See iac/README.md "Bootstrap order".
terraform {
  backend "s3" {
    bucket         = "obsidion-tfstate-dev"
    key            = "iac/dev/terraform.tfstate"
    region         = "us-east-1"
    dynamodb_table = "obsidion-tfstate-locks"
    encrypt        = true
  }
}
