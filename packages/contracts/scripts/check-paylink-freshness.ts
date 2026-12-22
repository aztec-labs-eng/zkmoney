import { readFileSync, existsSync } from "fs"
import { resolve } from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { ZKJWT_VKEY_HASH, ZKJWT_VK_BASE64 } from "../../core/src/constants/index.js"

const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../")

const RECOMPILE_FIX = "cd packages/contracts && pnpm recompile:paylinks"

export class DriftError extends Error {}

export function assertHexAddress(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new DriftError(
      `${label} is not a 0x-prefixed 64-nibble hex address (got ${JSON.stringify(value)})`,
    )
  }
  return value
}

export function sameAddress(a: string, b: string): boolean {
  try {
    return BigInt(a) === BigInt(b)
  } catch {
    throw new DriftError(`sameAddress: invalid hex input — "${a}" / "${b}"`)
  }
}

interface Drift {
  check: string
  message: string
  fix: string
}

export async function checkVkeyHash(args: {
  vkBuffer: Buffer
  expected: string
  vkBase64?: string
}): Promise<Drift[]> {
  const { vkBuffer } = args
  if (vkBuffer.length === 0 || vkBuffer.length % 32 !== 0) {
    throw new DriftError(
      `zkJWT vk is ${vkBuffer.length} bytes — expected a non-empty multiple of 32 ` +
        "(concatenated 32-byte big-endian field elements). The committed vk is malformed.",
    )
  }
  const expected = assertHexAddress(args.expected, "ZKJWT_VKEY_HASH")
  const { poseidon2Hash } = await import("@aztec-labs/foundation/crypto/poseidon")
  const fields: Fr[] = []
  for (let i = 0; i < vkBuffer.length; i += 32) {
    fields.push(Fr.fromBuffer(vkBuffer.subarray(i, i + 32)))
  }
  const computed = (await poseidon2Hash(fields)).toString()
  const drifts: Drift[] = []
  if (!sameAddress(computed, expected)) {
    drifts.push({
      check: "D",
      message:
        `ZKJWT_VKEY_HASH = ${expected} but the committed zkJWT vk hashes to ${computed} — ` +
        "the circuit changed and the ZKJWT_VKEY_HASH constant was not refreshed",
      fix: RECOMPILE_FIX,
    })
  }
  if (args.vkBase64 !== undefined && args.vkBase64 !== vkBuffer.toString("base64")) {
    drifts.push({
      check: "D",
      message:
        "ZKJWT_VK_BASE64 does not match the committed circuits/zkJWT/target/vk/vk bytes — " +
        "the vk was regenerated without refreshing the constant",
      fix: RECOMPILE_FIX,
    })
  }
  return drifts
}

function report(drifts: Drift[]): void {
  if (drifts.length === 0) {
    console.log("✅ paylink freshness checks passed")
    return
  }
  for (const d of drifts) {
    console.error(`❌ [Check ${d.check}] ${d.message}`)
    console.error(`   Fix: ${d.fix}\n`)
  }
  process.exit(1)
}

async function main(): Promise<void> {
  const vkPath = resolve(repoRoot, "packages/contracts/circuits/zkJWT/target/vk/vk")
  if (!existsSync(vkPath)) {
    throw new DriftError(
      `zkJWT vk not found at ${vkPath} — it is committed, so a missing file is a broken ` +
        "checkout, not a Check D skip.",
    )
  }
  const vkBuffer = readFileSync(vkPath)

  report(await checkVkeyHash({ vkBuffer, expected: ZKJWT_VKEY_HASH, vkBase64: ZKJWT_VK_BASE64 }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`❌ ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  })
}
