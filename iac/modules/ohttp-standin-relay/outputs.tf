output "alb_dns_name" {
  description = "Point the relay's host name here (CNAME or alias)."
  value       = one(aws_lb.this[*].dns_name)
}

output "alb_zone_id" {
  value = one(aws_lb.this[*].zone_id)
}

output "egress_ip" {
  description = "Add to the tier's ohttp_gateway_relay_egress_cidrs as <ip>/32, or the gateway's WAF blocks this relay."
  value       = one(aws_eip.egress[*].public_ip)
}
