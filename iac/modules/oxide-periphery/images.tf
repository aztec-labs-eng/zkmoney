# One repository per service image, so a release of one service never evicts another's running image. The
# observer's repository is in l1-observer.tf.
module "image" {
  source   = "../lib/ecr-repo"
  for_each = toset(["oxide-relayer", "resolver-service"])

  name = "zkmoney-${each.key}-${var.target}"
}
