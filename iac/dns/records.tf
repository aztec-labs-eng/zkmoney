# Records in the zk.money zone, replicated from the old account's hosted zone.
#
# Organised as one locals map per record type + one for_each resource per
# type — adding a record is a one-line PR to the right map. Keys are
# zone-relative names ("" = apex, "www" = www.zk.money, etc.).
#
# SOA and the apex NS set are NOT here — Route 53 manages those with the
# zone itself.

######### TXT records ###############

locals {
  txt_records = {
    "" = ["v=spf1 mx include:_spf.google.com include:servers.mcsv.net -all"]
    # Replicated verbatim from the old zone — note the doubled "mailto:mailto:"
    # in rua/ruf is a pre-existing typo there (aggregate/forensic reports
    # won't deliver). Fix in a follow-up PR once the cutover is verified.
    "_dmarc" = ["v=DMARC1;p=reject;sp=reject;pct=100;adkim=s;aspf=s;rua=mailto:mailto:hello@aztecprotocol.com;ruf=mailto:mailto:hello@aztecprotocol.com;fo=0:1:d:s"]
    # ENS DNSSEC import anchor. Assigns ENS ownership of zk.money to the
    # staging deployer on Sepolia (proveAndClaimWithResolver). Update to the
    # mainnet Safe address before running the mainnet ENS claim.
    "_ens" = ["a=0x14b03bd5380c68658bc66962c793eb3aee9fc59b"]
  }
}

######### CNAME records ###############

locals {
  cname_records = {
    # ACM validation (cert in the old account — keeps that cert renewing
    # until CloudFront moves over; replace when this account issues its own)
    "_a6b33809c62f57ca34adcc309f7a7c80" = {
      ttl     = 60
      records = ["_59089ad4a6799b1aa24fccb80ea6b844.vhzmpjdqfx.acm-validations.aws."]
    }
    # Paylink landing page (@obsidion/paylink-web) on Vercel. "test" is not
    # a delegated subzone (only dev/staging are), so both are apex-zone CNAMEs.
    "paylink"      = { ttl = 300, records = ["cname.vercel-dns.com."] }
    "paylink.test" = { ttl = 300, records = ["cname.vercel-dns.com."] }
    # WebAuthn RP origins (@obsidion/auth-web, one Vercel project serving
    # both) — passkey AASA (webcredentials) + .well-known/webauthn related
    # origins. "auth" is the mainnet RP, "auth.test" the testnet/sandbox RP.
    "auth"      = { ttl = 300, records = ["cname.vercel-dns.com."] }
    "auth.test" = { ttl = 300, records = ["cname.vercel-dns.com."] }
  }
}

######### A/AAAA alias records (CloudFront) ###############
# Alias records, not CNAMEs — apex can't CNAME, and alias queries are free.
# Distributions currently live in the old account; cross-account aliases
# work fine (alias targets resolve by DNS name, not ownership).

locals {
  # name => CloudFront distribution domain
  a_alias_records = {
    ""    = "dbxgvn2ahohf9.cloudfront.net"
    "www" = "df5s6hcxbm1xr.cloudfront.net"
    "old" = "d1duyizygu40we.cloudfront.net"
  }

  # Only distributions with IPv6 enabled get an AAAA
  aaaa_alias_records = {
    "" = "dbxgvn2ahohf9.cloudfront.net"
  }

  # CloudFront's fixed hosted zone ID — same for every distribution
  cloudfront_zone_id = "Z2FDTNDATAQYW2"
}

######### NS records (subzone delegations) ###############

locals {
  ns_records = {
    "dev" = {
      ttl = 300
      records = [
        "ns-1998.awsdns-57.co.uk.",
        "ns-432.awsdns-54.com.",
        "ns-1134.awsdns-13.org.",
        "ns-985.awsdns-59.net.",
      ]
    }
    "staging" = {
      ttl = 300
      records = [
        "ns-301.awsdns-37.com.",
        "ns-1083.awsdns-07.org.",
        "ns-736.awsdns-28.net.",
        "ns-1565.awsdns-03.co.uk.",
      ]
    }
  }
}

######### Route 53 records ###############

resource "aws_route53_record" "txt" {
  for_each = local.txt_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "TXT"
  ttl      = 60
  records  = each.value
}

resource "aws_route53_record" "cname" {
  for_each = local.cname_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "CNAME"
  ttl      = each.value.ttl
  records  = each.value.records
}

resource "aws_route53_record" "a_alias" {
  for_each = local.a_alias_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "A"

  alias {
    name                   = each.value
    zone_id                = local.cloudfront_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "aaaa_alias" {
  for_each = local.aaaa_alias_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "AAAA"

  alias {
    name                   = each.value
    zone_id                = local.cloudfront_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "ns" {
  for_each = local.ns_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "NS"
  ttl      = each.value.ttl
  records  = each.value.records
}

######### DS records (subzone DNSSEC delegation) ###############

resource "aws_route53_record" "staging_ds" {
  zone_id = aws_route53_zone.zk_money.zone_id
  name    = "staging"
  type    = "DS"
  ttl     = 300
  records = ["52356 13 2 1CFA1E56321CDC7D84D7BBE38F6D996372ADF8D155AEFFA7A13B23A587DFA036"]
}

