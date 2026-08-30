# required_providers so callers can pass an aliased provider (the WAF/CloudFront log buckets are
# created in us-east-1) without a validation warning.
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0"
    }
  }
}
