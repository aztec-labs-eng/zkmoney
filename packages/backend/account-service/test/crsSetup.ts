/**
 * Vitest global setup: gives bb a CRS cache of the suite's own, which holds the one point the verifier reads, so a
 * test downloads nothing. bb reads its BN254 points from CRS_PATH (default ~/.bb-crs), and on a cache that lacks them
 * it downloads them from the CRS host, waiting up to 60s on a response: as long as a proof test's own timeout.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** bb's cache of uncompressed BN254 G1 points: each one its x then its y, 32 bytes big-endian. */
const G1_POINTS = "bn254_g1.dat"
/** What bb itself leaves in a cache it only read. */
const LOCK = "crs.lock"

let crsPath: string | undefined

export function setup() {
  crsPath = mkdtempSync(join(tmpdir(), "account-service-crs-"))
  // The first point of the CRS is the G1 generator, (1, 2).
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
    // Vitest only logs what a teardown throws: the exit code is what fails the run.
    process.exitCode = 1
    throw new Error(
      `[crsSetup] bb added ${added.join(", ")} to the suite's CRS cache: ` +
        "the verifier needs more than the point test/crsSetup.ts seeds, and downloaded the rest",
    )
  }
}
