output "alb_dns_name" {
  description = "Point the relay's host name here (CNAME or alias)."
  value       = one(aws_lb.this[*].dns_name)
}

output "alb_zone_id" {
  value = one(aws_lb.this[*].zone_id)
}

output "egress_ip" {
  description = "Allocated even while disabled. Add to every tier's ohttp_gateway_relay_egress_cidrs as <ip>/32 when the module is first applied, or the gateway's WAF blocks this relay."
  value       = aws_eip.egress.public_ip
}
