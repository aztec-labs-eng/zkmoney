terraform {
  backend "s3" {
    bucket       = "obsidion-tfstate-staging"
    key          = "iac/staging/terraform.tfstate"
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}
