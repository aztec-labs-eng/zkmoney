# Prod-account state. Create the bucket first (prod creds):
#   ./iac/scripts/bootstrap-tfstate.sh obsidion-tfstate-prod --account <PROD_ACCOUNT_ID>
terraform {
  backend "s3" {
    bucket       = "obsidion-tfstate-prod"
    key          = "iam/prod/terraform.tfstate"
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}
