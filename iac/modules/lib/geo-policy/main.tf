# Geo restrictions every zk.money edge applies (ULT-678). Roots read this module instead of
# carrying their own lists; whether a consumer counts or blocks is the consumer's call.
locals {
  countries = ["CU", "GB", "IR", "KP"]
  regions   = ["UA-09", "UA-14", "UA-43", "US-NY"]
}
