# Host zone for prod-backed wallet previews (iac/zkmoney-app); delegated by NS from iac/accounts/prod, unsigned.

resource "aws_route53_zone" "preview" {
  name    = var.preview_domain_zone
  comment = "${var.preview_domain_zone} — managed by terraform (iac/accounts/staging)"

  # The parent's NS set pins this zone's name servers.
  lifecycle {
    prevent_destroy = true
  }
}
