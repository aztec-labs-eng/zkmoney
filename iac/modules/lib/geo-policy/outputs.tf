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

output "country_response_override" {
  description = "Country-specific WAF block response that replaces the default legal response."
  value       = local.country_response_override
  precondition {
    condition     = contains(local.countries, local.country_response_override.country_code)
    error_message = "The country response override must name a blocked country."
  }
}
