output "desktop_downloads_bucket" {
  description = "Download S3 bucket — the release-publish workflow uploads desktop/** here. Set as the GitHub var DESKTOP_S3_BUCKET (prod) / DESKTOP_STAGING_S3_BUCKET (staging)."
  value       = module.desktop_downloads.bucket_id
}

output "desktop_downloads_distribution_id" {
  description = "CloudFront distribution ID behind dl.<zone> — the publish workflow invalidates /desktop/latest* here. Set as DESKTOP_CDN_DISTRIBUTION_ID (prod) / DESKTOP_STAGING_CDN_DISTRIBUTION_ID (staging), and feed it back into the matching account root's desktop_downloads_distribution_id to narrow the publish role's invalidation grant to this one distribution."
  value       = module.desktop_downloads.distribution_id
}

output "desktop_downloads_distribution_domain" {
  description = "Public *.cloudfront.net domain of the distribution. The dl.<zone> alias records point here; it is also how the CDN is reachable while publish_dns is false."
  value       = module.desktop_downloads.distribution_domain
}

output "desktop_downloads_base_url" {
  description = "Base URL for installer links and electron-updater feeds (https://dl.<zone>/desktop, no trailing slash). Set as DESKTOP_DL_BASE_URL (prod) / DESKTOP_STAGING_DL_BASE_URL (staging)."
  value       = module.desktop_downloads.downloads_base_url
}
