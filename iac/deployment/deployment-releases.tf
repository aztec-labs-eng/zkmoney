# Commit-scoped deployment releases. Infra, backend, and contract deploys independently publish
# observed results into one item keyed by the full Obsidion source commit. The table is deliberately
# a plain encrypted KV: release identity is (target, sourceCommit), so there is no sort key, TTL,
# stream, or index to maintain.

module "deployment_releases" {
  source = "../modules/lib/dynamodb-kv-table"

  name          = "obsidion-${var.environment}-deployment-releases"
  partition_key = "sourceCommit"

  point_in_time_recovery = var.environment == "prod"
  deletion_protection    = var.environment == "prod"
}

