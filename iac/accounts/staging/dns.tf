# The staging.zk.money hosted zone and its account-level records. Delegated (NS + DS) from the
# parent zk.money zone in iac/accounts/prod; signed in dnssec.tf. Service roots add their own
# hostnames by looking the zone up by name.

resource "aws_route53_zone" "service" {
  name    = var.service_domain_zone
  comment = "${var.service_domain_zone} — managed by terraform (iac/accounts/staging)"

  # The parent's NS + DS records and the KSK are pinned to this zone id; recreating it takes the
  # whole subzone offline.
  lifecycle {
    prevent_destroy = true
  }
}

# One locals map per record type, keys zone-relative (same shape as iac/accounts/prod/dns.tf).

######### CNAME records ###############

locals {
  cname_records = {
    # Wallet download page (desktop-download-web Vercel project, project-specific target). A specific
    # record beats the *.staging.zk.money preview wildcard the backend tier writes.
    "download" = { ttl = 300, records = ["1390e39e9fac466c.vercel-dns-016.com."] }
    # Product docs, served by the same project on its own host.
    "docs" = { ttl = 300, records = ["1390e39e9fac466c.vercel-dns-016.com."] }
  }
}

resource "aws_route53_record" "cname" {
  for_each = local.cname_records
  zone_id  = aws_route53_zone.service.zone_id
  name     = each.key
  type     = "CNAME"
  ttl      = each.value.ttl
  records  = each.value.records
}
