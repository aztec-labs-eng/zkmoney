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
