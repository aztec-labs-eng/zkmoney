/**
 * Device adapter (U3/U6 wiring) — turns device state into the two inputs
 * createMigrationSteps needs: the `MobileV4Prover` and the `ExitBundleRequest`.
 *
 * The prover lazily boots the frozen v4 runtime (sdk-mobile-v4's
 * `createV4ExitRuntime`: v4 node + PXE on the v4 store + re-established account +
 * RemoteTeeSigner) on first use. Booting the v4 toolchain flips the AMBIENT native
 * generation (bb/acvm/noirc selectors) to v4 for the duration of the exit —
 * `restoreCanonicalToolchain` flips it back; v5 background ops during an exit may
 * transiently fail and retry.
 *
 * Trust-model note: the `ExitBundleRequest` DTO is the SDK exit-runner's IPC shape
 * and carries RAW keys because that runner uses ECDSA test accounts. On device:
 *   - `secretKey`     — the account master secret (auth service / Keychain).
 *   - `signingKey`    — a raw ECDSA key exists only for test accounts; production
 *                       passkeys authorize through the prover's auth provider, so
 *                       this DTO field stays a non-key sentinel.
 *   - `teeSecretKey`  — NEVER on device: the co-signature comes from the REMOTE
 *                       enclave (manifest enclaveUrl); sentinel below.
 */
import type { GenerationManifestEntry, NetworkType } from "@obsidion/core/types"
import { GENERATIONS } from "@obsidion/core/constants"
import { createStore } from "@obsidion/aztec-sqlite-store"
import { createLogger } from "@aztec/foundation/log"
import { generationStorePrefix } from "@obsidion/front-core"
import type { Hex } from "viem"
import type { ExitRequestInputs } from "./buildExitRequest"
import type { MobileV4Prover } from "./v4StackDeps"
import { bindGenerationToolchainUnlocked } from "../platform/generationToolchain"
import { deriveStealthKey } from "../platform/oxide/oxideAccountKeys"

// The TEE co-signature is remote (enclave), never a device secret. The runtime
// builds a RemoteTeeSigner from the manifest enclaveUrl and the request field is
// ignored — a documented non-secret placeholder, NOT a key.
const TEE_REMOTE_SENTINEL = "0x" + "00".repeat(32)

// Enumeration is authorized by the account's on-device auth provider (passkey in
// production, ECDSA in test). No raw key rides in the DTO (bare hex — no 0x).
const SIGNING_KEY_PASSKEY_SENTINEL = "00".repeat(32)

// exitTxRef when submitWithdrawal found every unit already landed (no new tx this pass).
export const ALREADY_LANDED_EXIT_REF = "already-landed"

/** Auth surface the prover needs — both mobile auth services satisfy it. */
export interface V4ExitAuthService {
  getSecretKey(): Promise<{ toString(): string } | undefined>
  getAuthProvider(): Promise<unknown>
}

export interface DeviceV4ProverDeps {
  frozen: GenerationManifestEntry
  networkName: string
  network: NetworkType
  isTestAccount: boolean
  l1RpcUrl: string
  l1ChainId: number
  authService: V4ExitAuthService
  /** Contract-service options routed at the FROZEN band's registries. */
  contractOptions: { addressRegistryURL?: string; [k: string]: unknown }
  /**
   * Oxide manifest carrying the frozen band's versions.v4 tuple. Set on remote networks
   * (the shipped staging manifest is dual-band); unset on sandbox, which falls back to
   * the frozen band's local registry route (/oxide/sandbox.json).
   */
  frozenManifestUrl?: string
  /** Persistent KV caching anchor-state witnesses before the node prunes them. */
  witnessCache?: {
    getItem(key: string): Promise<string | null>
    setItem(key: string, value: string): Promise<void>
  }
  /** localhost → dev-machine rewrite for physical devices. */
  toDeviceUrl: (url: string) => string
  /**
   * Resolve the refund's L1 recipient — the user's own v5 SIPA deposit address. Gated on the
   * account's Registry record already being on the canonical rollup (throws otherwise). The
   * escape proof binds this recipient, so the refund lands straight in the SIPA pipeline.
   */
  resolveL1Recipient: () => Promise<string>
  /**
   * Stored paylink rows to exit as escrow units (decode-gated via eligibleEscrowRows).
   * Resolved at boot so a retry re-reads the live rows. The descriptor strings carry
   * spendable secrets — never logged; the runtime identifies units by txHash only.
   */
  getPaylinkDescriptors?: () => Promise<
    Array<{ link: string; taggingSecret: string; txHash: string }>
  >
}

export interface BootedRuntime {
  runtime: import("@obsidion/sdk-mobile-v4").V4ExitRuntime
  secretKeyHex: string
  l1Recipient: string
}

/** Resolve the frozen deployment's enclave URL from its band's oxide manifest. */
async function fetchFrozenEnclaveUrl(deps: DeviceV4ProverDeps): Promise<string> {
  let manifestUrl = deps.frozenManifestUrl
  if (!manifestUrl) {
    const registry = deps.frozen.services?.addressRegistry
    if (!registry) {
      throw new Error("v4 exit: frozen GENERATIONS entry has no services.addressRegistry")
    }
    manifestUrl = `${registry}/oxide/sandbox.json`
  }
  const url = deps.toDeviceUrl(manifestUrl)
  const res = await fetch(url)
  if (!res.ok)
    throw new Error(`v4 exit: frozen oxide manifest fetch failed (${res.status}) at ${url}`)
  const manifest = (await res.json()) as {
    versions?: Record<string, { current?: { enclaveUrl?: string; gitSha?: string } }>
  }
  const current = manifest.versions?.v4?.current
  const pinned = deps.frozen.expectedGitSha
  if (pinned && current?.gitSha && current.gitSha !== pinned) {
    console.warn(
      `[v4exit] frozen manifest gitSha ${current.gitSha} != pinned ${pinned} — oxide redeployed the v4 band since this build's pins were cut`,
    )
  }
  const enclaveUrl = current?.enclaveUrl
  if (!enclaveUrl)
    throw new Error("v4 exit: frozen oxide manifest has no versions.v4.current.enclaveUrl")
  return deps.toDeviceUrl(enclaveUrl)
}

/**
 * Boot the frozen v4 exit runtime. Building the v4 toolchain flips the ambient
 * native generation to v4 — call `restoreCanonicalToolchain` when the exit settles.
 */
async function bootRuntime(deps: DeviceV4ProverDeps): Promise<BootedRuntime> {
  console.log(`[v4exit] boot: gen=${deps.frozen.version} node=${deps.frozen.nodeUrl}`)
  // Checked before the auth prompt and any proving: the exit payload cannot be built without it,
  // and failing here names the missing pin instead of surfacing as a relayer that never executes.
  if (!deps.frozen.exitSubsidyManager) {
    throw new Error(
      `v4 exit: frozen GENERATIONS entry (version ${deps.frozen.version}) has no exitSubsidyManager`,
    )
  }
  const secretKey = await deps.authService.getSecretKey()
  if (!secretKey) {
    throw new Error("v4 exit: master secret unavailable (authentication cancelled?)")
  }
  const authProvider = await deps.authService.getAuthProvider()
  if (!authProvider) {
    throw new Error("v4 exit: auth provider unavailable")
  }

  const [{ simulator, prover }, enclaveUrl, paylinkDescriptors] = await Promise.all([
    // Unlocked: boot runs inside the caller's frozen lease, and re-acquiring would hang on the
    // first migration of a session, before any proof is built.
    Promise.resolve(bindGenerationToolchainUnlocked(deps.frozen.version)),
    fetchFrozenEnclaveUrl(deps),
    deps.getPaylinkDescriptors?.() ?? Promise.resolve([]),
  ])
  console.log(
    `[v4exit] toolchain bound (AMBIENT now v4); enclaveUrl=${enclaveUrl}; ${paylinkDescriptors.length} paylink escrow descriptor(s)`,
  )

  const dataDirectory = generationStorePrefix(deps.frozen.version, deps.networkName)
  const store = await createStore("pxe_data", { dataDirectory }, createLogger("pxe:v4exit:sqlite"))

  // The MSK-derived stealth EOA is the gas-paying L1 write signer for the refund submission (and
  // the key SP-B sweeps SIPAs with); a spendable secret, never logged. The refund RECIPIENT is the
  // user's own v5 SIPA deposit address, resolved here and bound into the escape proof — funds land
  // straight in the SIPA discovery pipeline, no intermediate stealth-EOA hop.
  const stealthKey = `0x${deriveStealthKey(secretKey).scalar.toString(16).padStart(64, "0")}` as Hex
  const l1Recipient = await deps.resolveL1Recipient()

  const { createV4ExitRuntime } = await import("@obsidion/sdk-mobile-v4")
  const runtime = await createV4ExitRuntime({
    nodeUrl: deps.toDeviceUrl(deps.frozen.nodeUrl ?? ""),
    l1RpcUrl: deps.l1RpcUrl,
    l1ChainId: deps.l1ChainId,
    dataDirectory,
    secretKey: secretKey.toString(),
    stealthKey,
    authProvider,
    enclaveUrl,
    portalAddress: deps.frozen.portalAddress ?? "",
    exitSubsidyManager: deps.frozen.exitSubsidyManager,
    isTestAccount: deps.isTestAccount,
    prover,
    store,
    simulator,
    network: deps.network,
    contractOptions: deps.contractOptions,
    witnessCache: deps.witnessCache,
    // The frozen registry slot — the runtime builds its own ISOLATED in-memory
    // storage from it (shared mobile storage caches the canonical addresses).
    contractServiceVersion: deps.frozen.contractServiceVersion ?? "0.0.2",
    paylinkDescriptors,
  })

  console.log(
    `[v4exit] runtime ready: account=${runtime.accountAddress} token=${runtime.l2TokenAddress} l1Recipient=${l1Recipient}`,
  )
  return { runtime, secretKeyHex: secretKey.toString(), l1Recipient }
}

/**
 * Flip the ambient native generation back to the canonical stack. Unlocked: this is the frozen
 * window's `finally` path, so the lease is still held — acquiring here would deadlock on exit.
 */
export async function restoreCanonicalToolchain(): Promise<void> {
  const canonical = GENERATIONS.find((g) => g.status === "canonical")
  if (canonical) await bindGenerationToolchainUnlocked(canonical.version)
}

/**
 * The device v4 prover plus the async ExitBundleRequest input source. The runtime
 * boots once, on the first prover call, and is shared with `getRequestInputs`.
 */
// Process-wide boot memo, keyed by frozen generation. The runtime holds the
// generation's ONE sqlite connection (op-sqlite allows a single connection per
// DB), and each drive/retry constructs a fresh prover — they must all share
// the same booted runtime, never re-boot it.
const bootedByVersion = new Map<number, Promise<BootedRuntime>>()

export function makeDeviceV4Prover(
  deps: DeviceV4ProverDeps,
  boot: (deps: DeviceV4ProverDeps) => Promise<BootedRuntime> = bootRuntime,
): {
  prover: MobileV4Prover
  getRequestInputs: () => Promise<ExitRequestInputs>
} {
  const getBooted = async (): Promise<BootedRuntime> => {
    let booted = bootedByVersion.get(deps.frozen.version)
    if (!booted) {
      booted = boot(deps).catch((err) => {
        bootedByVersion.delete(deps.frozen.version) // allow retry after a failed boot
        throw err
      })
      bootedByVersion.set(deps.frozen.version, booted)
    }
    return booted
  }

  const prover: MobileV4Prover = {
    async getBlockNumber() {
      return (await getBooted()).runtime.getBlockNumber()
    },
    async enumerateFrozenNotes() {
      return (await getBooted()).runtime.enumerateFrozenNotes()
    },
    async buildProof(request) {
      const { runtime } = await getBooted()
      return runtime.buildProof(request.l1Recipient)
    },
    async withdrawalLanded() {
      return (await getBooted()).runtime.withdrawalLanded()
    },
    async unitOutcomes() {
      return (await getBooted()).runtime.unitOutcomes()
    },
    async submitWithdrawal(l1Recipient) {
      const runtime = (await getBooted()).runtime
      const txHash = await runtime.submitWithdrawal(l1Recipient)
      if (txHash) return txHash
      // Multi-unit submit returns null in two cases: every unit already landed (a
      // benign race — a refund mined between the caller's landed-check and this loop),
      // or a genuine missing receipt. Distinguish by re-reading chain state: all-landed
      // is a no-op, not a failure — return a sentinel exitTxRef so the record terminalizes
      // cleanly. Only a truly un-landed null is a submission failure.
      if (await runtime.withdrawalLanded()) return ALREADY_LANDED_EXIT_REF
      throw new Error("v4 exit: refund submission returned no tx hash")
    },
    async nextExitPayload(request) {
      const { runtime } = await getBooted()
      // Resolved per payload, not reused from boot: resolveSipaAddress documents its result as
      // single-use, so every operation must bind its own freshly-gated address. The resolver's
      // canonical-rollup / is-self / self-heal gates run again with it.
      const l1Recipient = await deps.resolveL1Recipient()
      return runtime.nextExitPayload({
        l1Recipient,
        skipUnitKeys: request?.skipUnitKeys ?? [],
        rebuild: request?.rebuild ?? null,
      })
    },
    async nullifiersSpent(nullifiers) {
      return (await getBooted()).runtime.nullifiersSpent(nullifiers)
    },
    isProvingAvailable() {
      return deps.frozen.nativeRuntime === true
    },
  }

  const getRequestInputs = async (): Promise<ExitRequestInputs> => {
    const { runtime, secretKeyHex, l1Recipient } = await getBooted()
    return {
      frozen: deps.frozen,
      nodeUrl: deps.toDeviceUrl(deps.frozen.nodeUrl ?? ""),
      l1RpcUrl: deps.l1RpcUrl,
      l1ChainId: deps.l1ChainId,
      teeSecretKey: TEE_REMOTE_SENTINEL,
      signingKey: SIGNING_KEY_PASSKEY_SENTINEL,
      secretKey: secretKeyHex,
      accountAddress: runtime.accountAddress,
      l2TokenAddress: runtime.l2TokenAddress,
      l1Recipient,
    }
  }

  return { prover, getRequestInputs }
}
