/**
 * Read the pinned zkJWT fixtures produced by toolchainFixtures.ts.
 *
 * Deliberately dumb: no regeneration, no freshness repair. The cross-pin cells depend on a
 * fixture having been produced by a *specific* toolchain, so anything that could silently
 * rebuild one at the repo pin would invalidate the experiment rather than fix it.
 */

import { readFileSync, existsSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"

import type { ZkJwtFixture } from "./zkJwtFixtureHelpers"

const __dirname = dirname(fileURLToPath(import.meta.url))
export const TOOLCHAIN_RECORDS = resolve(__dirname, "../fixtures/toolchain/records")

export interface PinProvenance {
  pin: string
  nargo: { path: string; version: string }
  bb_binary: string
  bbjs: { path: string; version: string }
  proof_settings: Record<string, unknown>
  acir_sha256: string
  prover_toml_sha256: string
  vk_sha256: string
  vk_base64: string
  vk_field_count: number
  proof_field_count: number
  public_input_count: number
  public_inputs: string[]
  locally_verified: boolean
}

export interface PinFixture {
  pin: string
  provenance: PinProvenance
  /** Shape the paylink helpers expect. */
  fixture: ZkJwtFixture
  /** Same fixture with one canonically corrupted proof field — see make-corrupted-proofs.mjs. */
  corrupted: ZkJwtFixture
}

function readJson<T>(path: string): T {
  if (!existsSync(path)) {
    throw new Error(
      `missing toolchain record: ${path} — run test/utils/toolchainFixtures.ts and ` +
        `scripts/jwt/make-corrupted-proofs.mjs first`,
    )
  }
  return JSON.parse(readFileSync(path, "utf-8")) as T
}

export function loadPinFixture(pin: string): PinFixture {
  const dir = join(TOOLCHAIN_RECORDS, `fixture-${pin}`)
  const provenance = readJson<PinProvenance>(join(dir, "provenance.json"))
  const { proof } = readJson<{ proof: string[] }>(join(dir, "proof.json"))
  const { public_inputs } = readJson<{ public_inputs: string[] }>(join(dir, "public_inputs.json"))
  const { proof: corruptedProof } = readJson<{ proof: string[] }>(join(dir, "proof-corrupted.json"))

  if (!provenance.locally_verified) {
    throw new Error(`fixture for pin ${pin} was never verified at its own pin — refusing to use it`)
  }

  const base = { public_inputs, vk_base64: provenance.vk_base64 }
  return {
    pin,
    provenance,
    fixture: { ...base, proof },
    corrupted: { ...base, proof: corruptedProof },
  }
}

/** The origin-pin controls proving each corrupted proof is actually detectable. */
export function loadCorruptionControls(): Record<
  string,
  { usable_as_control: boolean; corrupt_index: number; before: string; after: string }
> {
  return readJson(join(TOOLCHAIN_RECORDS, "corruption-controls.json"))
}

/** S1's verdict — decides whether cell F is mandatory or skipped. */
export function loadS1(): { status: string; vk_bb25_over_acir22_base64?: string } {
  return readJson<{ s1: { status: string; vk_bb25_over_acir22_base64?: string } }>(
    join(TOOLCHAIN_RECORDS, "t0-static-screen.json"),
  ).s1
}

/**
 * Cell F's fixture: the OLD circuit executed and proven by the CURRENT client
 * (5.2 noirc_abi + 5.2 acvm_js + bb25). Its vk must equal vk_22 or the note's hash gate
 * rejects it before any verification happens.
 */
export function loadCellFFixture(): { fixture: ZkJwtFixture; provenance: Record<string, unknown> } {
  const dir = join(TOOLCHAIN_RECORDS, "fixture-F")
  const provenance = readJson<Record<string, unknown>>(join(dir, "provenance.json"))
  if (provenance.verdict !== "old_artifact_usable") {
    throw new Error(`cell F fixture unusable: verdict=${String(provenance.verdict)}`)
  }
  const { proof } = readJson<{ proof: string[] }>(join(dir, "proof.json"))
  const { public_inputs } = readJson<{ public_inputs: string[] }>(join(dir, "public_inputs.json"))
  return {
    provenance,
    fixture: { proof, public_inputs, vk_base64: provenance.vk_base64 as string },
  }
}
