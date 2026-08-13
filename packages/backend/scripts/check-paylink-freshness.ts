/**
 * Paylink freshness drift guard. Checks over the paylink pipeline
 * (core constants → committed vk / address registry → live oxide manifest):
 *
 *   D. ZKJWT_VKEY_HASH constant matches the Poseidon2 hash of the committed
 *      zkJWT verification key (the email deposit binds vkey_hash from this
 *      constant). Both sides are committed, so D runs in a clean checkout.
 *   B. (--oxide-manifest) The registry's assertedToken testnet address
 *      matches `l2Token` for the pinned stream in the live oxide manifest.
 *      The manifest pointer (URL + stack key) is resolved from the committed
 *      staging profile's live version.
 *
 * No paylink address is baked into bytecode — the token, OIDC key registry,
 * and zkJWT vkey hash are all per-deposit note bindings read at claim — so a
 * token redeploy never moves a paylink class id and there is no hardcoded
 * Noir address to check.
 *
 * Default mode runs D (repo-internal, deterministic). B is enforced by the
 * scheduled `--oxide-manifest` job (network fetch).
 *
 * Run from packages/backend:
 *   pnpm exec tsx scripts/check-paylink-freshness.ts [--oxide-manifest]
 */
import { readFileSync, existsSync } from "fs"
import { resolve } from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { Fr } from "@aztec/aztec.js/fields"
// Core constants is a leaf module (type-only @aztec imports), so importing
// the TS source directly works under tsx without building any package —
// required in CI, where no workspace dist/ exists after a bare install.
import {
  CONTRACT_SERVICE_VERSION,
  Network,
  ZKJWT_VKEY_HASH,
  ZKJWT_VK_BASE64,
} from "../../core/src/constants/index.js"

const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../")

const RECOMPILE_FIX =
  "cd packages/backend && pnpm run:deploy:testnet --version " +
  `${CONTRACT_SERVICE_VERSION} --recompilePaylinks`

// The token address is not baked into paylink bytecode (it is a per-deposit
// runtime arg), so a manifest drift is fixed by syncing the registry JSON
// alone — no recompile needed.
const MANIFEST_FIX =
  "1. cd packages/backend/address-registry && pnpm sync\n" + "  2. Commit the updated registry."

export class DriftError extends Error {}

/** Mirrors the `versionId` grammar in @obsidion/config-service's schema. */
const VERSION_ID = /^v[1-9][0-9]{0,3}$/

/** Reject malformed values BEFORE any comparison — a malformed value is its
 *  own loud failure, never a comparison input. Strict 64-nibble form, matching
 *  the L2_ADDRESS validation in OxideEnvRegistryClient / sync-from-oxide:
 *  every producer in this pipeline (registry sync, deploy patcher,
 *  Fr.toString class ids, manifest) emits full-width addresses, so anything
 *  shorter is malformed input, not a candidate for comparison. */
export function assertHexAddress(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new DriftError(
      `${label} is not a 0x-prefixed 64-nibble hex address (got ${JSON.stringify(value)})`,
    )
  }
  return value
}

/** Field-element equality: case-insensitive, leading-zero tolerant. */
export function sameAddress(a: string, b: string): boolean {
  try {
    return BigInt(a) === BigInt(b)
  } catch {
    throw new DriftError(`sameAddress: invalid hex input — "${a}" / "${b}"`)
  }
}

export function registryAddress(
  registry: Record<string, any>,
  contractName: string,
  label: string,
): string {
  const value = registry?.[CONTRACT_SERVICE_VERSION]?.[contractName]?.address?.[Network.TESTNET]
  return assertHexAddress(value, label)
}

interface Drift {
  check: string
  message: string
  fix: string
}

/** Check D: ZKJWT_VKEY_HASH constant vs the Poseidon2 hash of the committed
 *  zkJWT verification key. The vkey hash is a per-deposit note binding
 *  sourced from this constant (never baked into paylink bytecode), so a
 *  zkJWT circuit change that regenerates the vk without refreshing the
 *  constant strands every email-paylink deposit on a stale key (claim
 *  fails). Both the constant and circuits/zkJWT/target/vk/vk are committed,
 *  so this runs in a clean CI checkout.
 *
 *  Mirrors deploy.ts `refreshZkJwtVkeyHash`: the vk file is the raw
 *  concatenation of 32-byte big-endian field elements (the same array bb
 *  emits as `--output_format json`), and the hash is PLAIN Poseidon2 over
 *  those fields — NOT poseidon2HashWithSeparator, which would prepend the
 *  field count and produce a different value. */
export async function checkVkeyHash(args: {
  vkBuffer: Buffer
  expected: string
  /** ZKJWT_VK_BASE64 pin; when supplied it must be exactly the vk file's bytes. */
  vkBase64?: string
}): Promise<Drift[]> {
  const { vkBuffer } = args
  if (vkBuffer.length === 0 || vkBuffer.length % 32 !== 0) {
    // Malformed input is its own loud failure, never a comparison input —
    // same philosophy as assertHexAddress. A non-multiple-of-32 vk means the
    // committed file is not a field-element array at all.
    throw new DriftError(
      `zkJWT vk is ${vkBuffer.length} bytes — expected a non-empty multiple of 32 ` +
        "(concatenated 32-byte big-endian field elements). The committed vk is malformed.",
    )
  }
  const expected = assertHexAddress(args.expected, "ZKJWT_VKEY_HASH")
  const { poseidon2Hash } = await import("@aztec/foundation/crypto/poseidon")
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
  // The pinned vk fields (what claims send on-chain) must be the SAME bytes as the committed
  // file — a refreshed vk with a stale base64 pin fails every email claim on vkey-hash mismatch.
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

/** Check B's manifest pointer: the live version's `oxide` block in the committed
 *  staging profile. Read as plain JSON (this script does not depend on
 *  @obsidion/config-service), so both the live-version rule and the shape are
 *  reimplemented here — a malformed committed profile is a loud DriftError, not
 *  an incidental TypeError. Ids are `v<n>` and the highest is live, ordered by
 *  the numeric suffix like the leaf's own resolver (lexicographic would rank
 *  `v9` above `v10`). */
export function resolveStagingOxidePointer(profileDoc: any): {
  manifestUrl: string
  stack: string
} {
  const versions = profileDoc?.versions
  if (!versions || typeof versions !== "object" || Array.isArray(versions)) {
    throw new DriftError("staging profile carries no `versions` map")
  }
  const ids = Object.keys(versions)
  if (ids.length === 0) {
    throw new DriftError("staging profile carries no versions")
  }
  // Same id grammar the schema enforces. Leading zeros are refused there so the numeric suffix is
  // a total order; accepting `v01` here would rank it against `v1` as an equal.
  const malformed = ids.filter((id) => !VERSION_ID.test(id))
  if (malformed.length > 0) {
    throw new DriftError(`staging profile has malformed version ids: ${malformed.join(", ")}`)
  }
  let liveId = ids[0]!
  for (const id of ids) {
    if (Number(id.slice(1)) > Number(liveId.slice(1))) liveId = id
  }
  const version = versions[liveId]
  if (!version || typeof version !== "object") {
    throw new DriftError(`staging profile versions["${liveId}"] is not an object`)
  }
  const { manifestUrl, stack } = version.oxide ?? {}
  if (typeof manifestUrl !== "string" || manifestUrl.length === 0) {
    throw new DriftError(`staging profile versions["${liveId}"].oxide.manifestUrl is missing or empty`)
  }
  if (typeof stack !== "string" || stack.length === 0) {
    throw new DriftError(`staging profile versions["${liveId}"].oxide.stack is missing or empty`)
  }
  return { manifestUrl, stack }
}

/** Check B: registry assertedToken vs the live oxide manifest's `l2Token`
 *  for the pinned stream. Validation mirrors OxideEnvRegistryClient /
 *  sync-from-oxide: a malformed manifest is a loud error, not an inequality. */
export function checkManifestToken(args: {
  manifest: any
  stream: string
  registry: Record<string, any>
}): Drift[] {
  const { manifest, stream } = args
  if (!manifest || typeof manifest !== "object" || manifest.schemaVersion === undefined) {
    throw new DriftError("Oxide manifest is malformed: missing schemaVersion")
  }
  const current = manifest.versions?.[stream]?.current
  if (!current) {
    throw new DriftError(`Oxide manifest has no versions["${stream}"].current entry`)
  }
  // NOTE: `current.token` is the L1 ERC-20; the L2 asserted token is `l2Token`.
  const manifestToken = assertHexAddress(current.l2Token, `manifest ${stream}.current.l2Token`)
  const registryToken = registryAddress(
    args.registry,
    "assertedToken",
    "registry assertedToken.testnet",
  )
  if (!sameAddress(manifestToken, registryToken)) {
    return [
      {
        check: "B",
        message:
          `Oxide manifest ${stream}.current.l2Token = ${manifestToken} but the committed registry ` +
          `says ${registryToken} — oxide redeployed and the repo has not been synced`,
        fix: MANIFEST_FIX,
      },
    ]
  }
  return []
}

/** Three attempts with backoff and a per-attempt timeout. The final failure
 *  message says "unreachable" explicitly so a red scheduled run is triageable
 *  from the log line alone (infra blip vs real drift). */
async function fetchManifestWithRetry(url: string, attempts = 3): Promise<unknown> {
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      return await response.json()
    } catch (err) {
      lastError = err
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 2_000 * (i + 1)))
      }
    }
  }
  throw new DriftError(
    `Oxide manifest unreachable after ${attempts} attempts (${url}): ` +
      `${lastError instanceof Error ? lastError.message : lastError} — ` +
      "likely infra, not drift; retry or check CloudFront",
  )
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
  const oxideManifestMode = process.argv.includes("--oxide-manifest")

  const registry = JSON.parse(
    readFileSync(
      resolve(repoRoot, "packages/backend/address-registry/deployed-contracts.json"),
      "utf-8",
    ),
  )

  if (oxideManifestMode) {
    // A rollup migration is a NEW document (staging-v6.json), not a new version inside this one,
    // so the caller names the current one. No default: a stale default is exactly the failure
    // this guards against — it would sit green against a retired deployment forever.
    const profileId = process.env.STAGING_PROFILE_ID
    if (!profileId) {
      throw new DriftError(
        "STAGING_PROFILE_ID is required — name the staging profile document to check " +
          "(the same id the deployed wallets pin, e.g. staging-v5)",
      )
    }
    const profilePath = resolve(
      repoRoot,
      `packages/backend/config-service/profiles/${profileId}.json`,
    )
    if (!existsSync(profilePath)) {
      throw new DriftError(
        `no committed profile at ${profilePath} — set STAGING_PROFILE_ID to the current staging document`,
      )
    }
    const profileDoc = JSON.parse(readFileSync(profilePath, "utf-8"))
    if (profileDoc?.profileId !== profileId) {
      throw new DriftError(
        `profile ${profileId}.json declares profileId "${profileDoc?.profileId}" — the committed ` +
          "document and its filename disagree",
      )
    }
    const pointer = resolveStagingOxidePointer(profileDoc)
    // Retry transient fetch failures so an infra blip reads as "manifest
    // unreachable", not a drift-shaped red that trains people to ignore B.
    const manifest = await fetchManifestWithRetry(pointer.manifestUrl)
    report(checkManifestToken({ manifest, stream: pointer.stack, registry }))
    return
  }

  // The zkJWT vk is committed, so a missing file is a broken checkout — a
  // loud error, never a skip.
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

// Only run as a CLI — the test file imports the helpers above.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`❌ ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  })
}
