import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const G1_POINTS = "bn254_g1.dat"
const LOCK = "crs.lock"

let crsPath: string | undefined

export function setup() {
  crsPath = mkdtempSync(join(tmpdir(), "account-service-crs-"))
  const generator = Buffer.alloc(64)
  generator[31] = 1
  generator[63] = 2
  writeFileSync(join(crsPath, G1_POINTS), generator)
  process.env.CRS_PATH = crsPath
}

export function teardown() {
  if (!crsPath) return
  const added = readdirSync(crsPath).filter((file) => file !== G1_POINTS && file !== LOCK)
  rmSync(crsPath, { recursive: true, force: true })
  if (added.length > 0) {
    process.exitCode = 1
    throw new Error(
      `[crsSetup] bb added ${added.join(", ")} to the suite's CRS cache: ` +
        "the verifier needs more than the point test/crsSetup.ts seeds, and downloaded the rest",
    )
  }
}
