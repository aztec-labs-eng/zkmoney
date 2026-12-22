import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export default async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "obsidion-lightnode-"))
  process.env.LN_SNAPSHOT_DIR ??= join(dir, "snapshots")
  process.env.PXE_DATA_ROOT = join(dir, "pxe")
  return () => rm(dir, { recursive: true, force: true })
}
