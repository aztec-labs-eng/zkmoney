output "countries" {
  description = "ISO 3166-1 alpha-2 country codes."
  value       = local.countries
}

output "regions" {
  description = "ISO 3166-2 region codes, <country>-<region>."
  value       = local.regions
  precondition {
    condition     = length(setintersection(toset(local.countries), toset([for r in local.regions : split("-", r)[0]]))) == 0
    error_message = "A region's country is already in countries; the whole country is blocked, drop the region."
  }
}

output "block_page" {
  description = "Self-contained HTML for a geo 403. Browser-facing edges pass this as geo_block_body; API edges keep the plain-text default."
  value       = file("${path.module}/block-page.html")
  precondition {
    # The page is ASCII, so characters are bytes.
    condition     = length(file("${path.module}/block-page.html")) <= 10240
    error_message = "block-page.html exceeds WAF's 10,240-byte custom response body."
  }
}
