variable "name_prefix" {
  description = "Prefix applied to instance/SG/role names. Defaults to `dev` because this module is dev-tier-only."
  type        = string
  default     = "dev"
}

variable "aws_region" {
  description = "Region the host runs in. Used to scope the instance profile's ssm:GetParameter ARN and kms:Decrypt ViaService condition."
  type        = string
}

variable "instance_type" {
  description = "EC2 instance type. t3.large (2 vCPU / 8 GiB) is the minimum that holds the 8-container compose stack plus a parallel `docker compose build` without OOM-killing services. t3.medium worked in steady state but tipped over on cold builds; bumped to t3.large after that pattern surfaced. Size up further if compose builds run slow."
  type        = string
  default     = "t3.large"
}

variable "root_volume_size" {
  description = "Root volume size in GB. Holds OS + cloned repo + build context. Postgres data and Docker images/layers live on the separate persistent data volume (see `data_volume_size`), so this volume is replaceable without data loss."
  type        = number
  default     = 50
}

variable "data_volume_size" {
  description = "Persistent EBS data volume size in GB. Mounted at /mnt/data and used as Docker's data-root, so it carries all images, named volumes (including pgdata for the 4 dev databases), and the build layer cache. Survives instance replacement (instance-type change, AMI update, manual taint) because the volume is independent of the EC2 instance lifecycle."
  type        = number
  default     = 50
}

variable "tags" {
  description = "Extra tags merged on top of the AWS provider's default_tags."
  type        = map(string)
  default     = {}
}

variable "contracts_artifacts_bucket_arn" {
  description = "ARN of the S3 bucket holding the precompiled contracts artifact tarballs. The instance role gets read access so deploy-host.sh can fetch the precompiled tarball instead of running nargo locally."
  type        = string
}
