# The launch campaign's AWS resources (packages/launch-campaign-web): API, OG bucket + CDN, push
# queue + worker, database, the parallel S3 + CloudFront front end, and their DNS. One root, three
# environments: `-var environment=dev|staging|prod`. Each lives in its own AWS account, so every run pairs that account's credentials
# with its own injected backend state:
#   terraform init \
#     -backend-config=bucket=<state-bucket-in-that-account> \
#     -backend-config=key=iac/envs/<env>/launch-campaign/terraform.tfstate

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

# Staging and prod keep user emails and IPs in RDS, which must reside in the US. Dev's data lives in
# Neon, so its AWS pieces stay in London.
locals {
  default_regions = { dev = "eu-west-2", staging = "us-east-1", prod = "us-east-1" }
  region          = coalesce(var.aws_region, local.default_regions[var.environment])
}

provider "aws" {
  region  = local.region
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      component = "launch-campaign"
      managedBy = "terraform"
    }
  }
}

# CloudFront viewer certificates live in us-east-1; the CDN (cdn.tf) and the parallel front end
# (frontend.tf, invite.tf) certificates use this alias.
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      component = "launch-campaign"
      managedBy = "terraform"
    }
  }
}

# The interlock: `-var environment=<x>` against another environment's credentials must die before
# anything is planned (same pattern as iac/zkmoney-app/environment.tf). A null expected id skips
# the check.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = lookup(var.expected_account_ids, var.environment, null) == null || self.account_id == lookup(var.expected_account_ids, var.environment, null)
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account. Wrong -var environment for these credentials (or vice versa)."
    }
  }
}

# S3 names are global and a deleted name stays pinned to its old region for a while, so the region
# is part of the derived name: recreating the bucket elsewhere never waits on the old name.
locals {
  bucket_name = coalesce(var.bucket_name, "zkmoney-launch-campaign-og-${var.environment}-${local.region}")
}

resource "aws_s3_bucket" "og_images" {
  bucket = local.bucket_name
}

resource "aws_s3_bucket_ownership_controls" "og_images" {
  bucket = aws_s3_bucket.og_images.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# ACL-based public access stays blocked; the bucket policy below is the only public surface.
resource "aws_s3_bucket_public_access_block" "og_images" {
  bucket = aws_s3_bucket.og_images.id

  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = false
  restrict_public_buckets = false
}

# OG cards must be publicly fetchable: link previews (Slack, iMessage, X) request og:image with no
# credentials. The cards carry nothing beyond the already-public X handle. With the CDN enabled
# (cdn.tf) the distribution reads via Origin Access Control; direct public read stays so
# already-shared S3 URLs keep working.
resource "aws_s3_bucket_policy" "og_images_public_read" {
  bucket = aws_s3_bucket.og_images.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(
      [{
        Sid       = "PublicReadOgCards"
        Effect    = "Allow"
        Principal = "*"
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.og_images.arn}/og/*"
      }],
      local.cdn_domain == null ? [] : [{
        Sid       = "CloudFrontReadOgCards"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.og_images.arn}/og/*"
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.og[0].arn } }
      }]
    )
  })

  depends_on = [aws_s3_bucket_public_access_block.og_images]
}

# The Vercel function writes cards with this user's credentials (OG_IMAGE_S3_ACCESS_KEY_ID /
# OG_IMAGE_S3_SECRET_ACCESS_KEY env vars). Access keys are created out-of-band so no secret enters
# TF state:
#   aws iam create-access-key --user-name launch-campaign-og-writer-<env>
resource "aws_iam_user" "og_writer" {
  name = "launch-campaign-og-writer-${var.environment}"
}

resource "aws_iam_user_policy" "og_writer" {
  name = "og-images-read-write"
  user = aws_iam_user.og_writer.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # DeleteObject releases the og/*.lock generation lease (src/api/og-image.ts).
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.og_images.arn}/og/*"
      },
      {
        # Without ListBucket, HeadObject on a missing key answers 403 instead of 404, and the
        # app's exists-check (server/og-image.ts) treats 403 as an error.
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.og_images.arn
      },
    ]
  })
}
