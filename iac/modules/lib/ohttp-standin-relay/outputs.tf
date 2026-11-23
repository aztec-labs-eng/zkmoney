output "alb_dns_name" {
  description = "Point the relay's host name here (CNAME or alias)."
  value       = one(aws_lb.this[*].dns_name)
}

output "alb_zone_id" {
  value = one(aws_lb.this[*].zone_id)
}

output "egress_ip" {
  description = "Allocated even while disabled. Add to every tier's ohttp_gateway_relay_egress_cidrs as <ip>/32 beside the vendor relay's egress ranges, never alone: a list holding only this address blocks the independent relay."
  value       = aws_eip.egress.public_ip
}
