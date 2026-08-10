variable "name_prefix" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_id" {
  description = "Private subnet ID. Bastion reaches SSM via NAT."
  type        = string
}

variable "instance_type" {
  type    = string
  default = "t4g.nano"
}

variable "tags" {
  type    = map(string)
  default = {}
}
