# The dev.zk.money hosted zone. Delegated (NS) from the parent zk.money zone in iac/accounts/prod;
# no DNSSEC. Service roots add their own hostnames by looking the zone up by name.

resource "aws_route53_zone" "service" {
  name    = var.service_domain_zone
  comment = "${var.service_domain_zone} — managed by terraform (iac/accounts/dev)"

  # The parent's NS record set is pinned to this zone's name servers; recreating it breaks resolution.
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_route53_zone" "plyg" {
  name = "plyg.zk.money"
  tags = { env = "playground" }
  lifecycle { prevent_destroy = true }
}
