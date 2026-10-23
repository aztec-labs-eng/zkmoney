# Bridge-claim resume state for the contracts deploy (state.json + passwordFpcBootstrap.json per
# network). No public access; object reads stay in-account. Named outside obsidion-<env>-* on
# purpose: the PR plan role reads every object in that namespace, and these objects can carry a
# claim secret.

resource "aws_s3_bucket" "deploy_state" {
  bucket = "obsidion-deploy-state-${local.environment_prefix}${var.installation == null ? "" : "-${var.installation}"}"
}

resource "aws_s3_bucket_public_access_block" "deploy_state" {
  bucket                  = aws_s3_bucket.deploy_state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "deploy_state" {
  bucket = aws_s3_bucket.deploy_state.id
  versioning_configuration { status = "Enabled" }
}
