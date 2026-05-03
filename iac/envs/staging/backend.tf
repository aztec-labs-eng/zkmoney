terraform {
  backend "s3" {
    bucket         = "obsidion-tfstate-staging"
    key            = "iac/staging/terraform.tfstate"
    region         = "us-east-1"
    dynamodb_table = "obsidion-tfstate-locks"
    encrypt        = true
  }
}
