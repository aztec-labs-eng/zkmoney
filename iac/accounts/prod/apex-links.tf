# Short links on the zk.money apex. The apex is the site's distribution (dns.tf's "" alias), so its
# viewer-request function redirects /p, /r, /connect and /pay/<tag> to the wallet and passes every
# other request to the site. Associating it needs the site's distribution in this root: see the
# README, "Apex short links". function/apex-links.test.mjs exercises it.
resource "aws_cloudfront_function" "apex_links" {
  name    = "zk-money-apex-links"
  runtime = "cloudfront-js-2.0"
  comment = "zk.money apex: short links to the wallet, the rest to the site"
  publish = true
  code    = file("${path.module}/function/apex-links.js")
}
