// Vitest global setup for the light-node configs: the run's own temporary directory, made before the workers start and
// removed when the run ends. It holds the run's world snapshots (snapshots.ts; LN_SNAPSHOT_DIR set by the caller keeps
// those across runs instead) and every PXE store a test opens by a relative name (PXE_DATA_ROOT, ObsidionWalletTest),
// so no store sits in the checkout or is shared with another run.
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export default async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "obsidion-lightnode-"))
  process.env.LN_SNAPSHOT_DIR ??= join(dir, "snapshots")
  process.env.PXE_DATA_ROOT = join(dir, "pxe")
  return () => rm(dir, { recursive: true, force: true })
}
