# Geo restrictions for AWS WAF-protected zk.money edges (ULT-678). Roots read this module instead of
# carrying their own lists; whether a consumer counts or blocks is the consumer's call.
locals {
  countries = ["CU", "GB", "IR", "KP"]
  regions   = ["UA-09", "UA-14", "UA-23", "UA-40", "UA-43", "UA-65", "US-NY"]
}
