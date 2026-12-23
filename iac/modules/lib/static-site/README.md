# static-site

One private, versioned S3 bucket behind its own CloudFront distribution. Supply a globally unique `bucket_name`; custom `aliases` require a validated `acm_certificate_arn` in `us-east-1`. Certificates and DNS records belong to the caller and existing DNS owner.

Publish content separately with explicit `Content-Type` and `Cache-Control` metadata. The cache policy respects origin freshness up to one year, with zero minimum and default TTLs. Invalidate changed mutable paths after publication; retain previous object versions for rollback.

Public reads go through CloudFront. Its scoped `ListBucket` permission makes missing objects return 404. `/` serves `index.html`; other HTTPS paths resolve directly to S3 keys, without authentication. An optional `viewer_request_function_code` rewrites or refuses requests before the lookup, and can read one key-value store (`viewer_request_function_kvs_arn`). An optional `not_found_page` answers missing keys with that page and HTTP 404.
