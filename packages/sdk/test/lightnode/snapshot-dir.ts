// Vitest global setup for the light-node configs: the run's snapshot directory (snapshots.ts), made before the
// workers start and removed when the run ends. LN_SNAPSHOT_DIR set by the caller keeps snapshots across runs instead.
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export default async function setup() {
  if (process.env.LN_SNAPSHOT_DIR) return
  const dir = await mkdtemp(join(tmpdir(), "obsidion-lightnode-"))
  process.env.LN_SNAPSHOT_DIR = dir
  return () => rm(dir, { recursive: true, force: true })
}
