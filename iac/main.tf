terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    bucket              = "zkmoney-tfstate-dev"
    key                 = "iac/envs/dev/mobile-demo/terraform.tfstate"
    region              = "eu-west-2"
    allowed_account_ids = ["537528034684"]
    use_lockfile        = true
    encrypt             = true
  }
}

locals {
  account_id                 = "537528034684"
  name                       = "zkmoney-dev-demo"
  github_host                = "token.actions.githubusercontent.com"
  caching_disabled_policy_id = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
}

provider "aws" {
  region              = "eu-west-2"
  allowed_account_ids = [local.account_id]

  default_tags {
    tags = {
      env       = "dev"
      project   = "obsidion-wallet"
      managedBy = "terraform"
      component = "mobile-demo"
    }
  }
}

data "aws_iam_openid_connect_provider" "github" {
  url = "https://${local.github_host}"
}

resource "aws_s3_bucket" "demo" {
  bucket        = local.name
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "demo" {
  bucket                  = aws_s3_bucket.demo.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_cloudfront_origin_access_control" "demo" {
  name                              = local.name
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "demo" {
  enabled             = true
  default_root_object = "index.html"
  price_class         = "PriceClass_100"
  comment             = local.name

  origin {
    domain_name              = aws_s3_bucket.demo.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.demo.id
    origin_id                = local.name
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.name
    viewer_protocol_policy = "redirect-to-https"
    cache_policy_id        = local.caching_disabled_policy_id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

resource "aws_s3_bucket_policy" "demo" {
  bucket = aws_s3_bucket.demo.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.demo.arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.demo.arn } }
    }]
  })
  depends_on = [aws_s3_bucket_public_access_block.demo]
}

resource "aws_iam_role" "deploy" {
  name = "${local.name}-deploy"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = data.aws_iam_openid_connect_provider.github.arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "${local.github_host}:aud" = "sts.amazonaws.com"
          "${local.github_host}:sub" = "repo:aztec-labs-eng@278675722/zkmoney@880588873:ref:refs/heads/mt/mobile-concept"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "publish" {
  name = "publish-demo"
  role = aws_iam_role.deploy.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.demo.arn
        Condition = { StringEquals = { "s3:ResourceAccount" = local.account_id } }
      },
      {
        Effect    = "Allow"
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.demo.arn}/*"
        Condition = { StringEquals = { "s3:ResourceAccount" = local.account_id } }
      },
    ]
  })
}

output "demo_aws_role_arn" {
  value = aws_iam_role.deploy.arn
}

output "demo_url" {
  value = "https://${aws_cloudfront_distribution.demo.domain_name}"
}
