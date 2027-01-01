# One repository per service image, so a release of one service never evicts another's running image. The
# observer's repository is in l1-observer.tf. No workflow pushes to oxide-relayer: the draining oxide-relayers pull
# their image from it at every start (drained-relayer.tf), and it leaves with them.
module "image" {
  source   = "../lib/ecr-repo"
  for_each = toset(["aztec-relayer", "oxide-relayer", "resolver-service"])

  name = "zkmoney-${each.key}-${var.target}"
}
