# Glue: the tier's app VPC (iac/modules/app-tier/modules/core) stands in for oxide's shared network. Subnets are
# ordered by availability zone, so a relayer's host_az_index keeps its host and volume in one zone.

data "aws_vpc" "app" {
  tags = { Name = "obsidion-${var.tier}-vpc" }
}

data "aws_subnets" "app" {
  for_each = toset(["public", "private"])

  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.app.id]
  }
  tags = { Tier = each.key }
}

data "aws_subnet" "app" {
  for_each = toset(flatten([for subnets in data.aws_subnets.app : subnets.ids]))
  id       = each.value
}

locals {
  subnet_ids_by_az = {
    for tier, subnets in data.aws_subnets.app :
    tier => [for key in sort([for id in subnets.ids : "${data.aws_subnet.app[id].availability_zone} ${id}"]) : split(" ", key)[1]]
  }
  network = {
    vpc_id             = data.aws_vpc.app.id
    public_subnet_ids  = local.subnet_ids_by_az["public"]
    private_subnet_ids = local.subnet_ids_by_az["private"]
  }
}
