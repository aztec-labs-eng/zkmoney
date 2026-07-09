/**
 * Device adapter (U3 wiring) — turns device state into the two inputs
 * createMigrationSteps needs: the `MobileV4Prover` and the `ExitBundleRequest`.
 *
 * Trust-model note: the `ExitBundleRequest` DTO is the SDK exit-runner's IPC
 * shape and carries RAW keys because that runner uses ECDSA test accounts. On a
 * real mobile account only SOME of those fields are device-sourceable:
 *   - `secretKey`     — the Aztec account secret (secure storage); needed to
 *                       decrypt/identify the account's frozen notes. Device-held.
 *   - `signingKey`    — a RAW ECDSA k256 key ONLY exists for test accounts
 *                       (IS_TEST_ACCOUNT). A production passkey/WebAuthn account
 *                       has no exportable signing key — enumeration authorizes
 *                       through the on-device passkey signer held by the prover,
 *                       not a raw key here. Device-sourceable ONLY in test mode.
 *   - `teeSecretKey`  — NEVER on device. The TEE co-signature is produced by the
 *                       REMOTE enclave; the prover builds a RemoteTeeSigner from
 *                       the oxide manifest enclaveUrl (as teeSignerSource does for
 *                       withdrawals). This DTO field is a harness artifact the
 *                       mobile prover ignores → set to a sentinel below.
 *
 * The runtime (booted frozen v4 PXE, the passkey/ECDSA account signer, the remote
 * TEE signer, the native v4 bb/acvm backend) is the device-gated seam gated on the
 * v4 snapshot boot + packaged v4 native toolchain (generation-versioning U6).
 * Until then, the runtime methods and device-secret accessors fail LOUD (R5), so a
 * migrate tap surfaces `failed` with a clear reason — never a silent no-op.
 *
 * ponytail: device-gated seam. Fill the runtime methods from sdk-mobile-v4 (v4
 * MigrationService/node) by composing the tested `v4ProverRuntime` helpers with
 * the real collaborators: `selectV4AuthMode` picks the account signer (passkey in
 * prod, ECDSA in test); `connectFrozenTeeSigner` binds a RemoteTeeSigner to the
 * frozen portal at the manifest enclaveUrl; `buildV4ProofMaterial` maps the
 * @oxide/refund-proof output. Wire `isProvingAvailable` to the native v4 bb probe
 * when U6 packages the symbol-namespaced forks.
 */
import type { GenerationManifestEntry } from "@obsidion/core/types"
import type { ExitRequestInputs } from "./buildExitRequest"
import type { MobileV4Prover } from "./v4StackDeps"

const DEVICE_GATED =
  "v4 migration runtime not wired: needs the booted frozen v4 PXE + the packaged " +
  "v4 native bb/acvm toolchain (generation-versioning U6). Real escape proofs are device-gated."

// The TEE co-signature is remote (enclave), never a device secret. The mobile
// prover builds a RemoteTeeSigner from the oxide manifest enclaveUrl and ignores
// this DTO field, so it is a documented non-secret placeholder — NOT a key.
const TEE_REMOTE_SENTINEL = "0x" + "00".repeat(32)

// Enumeration is authorized by the account's on-device signer the prover holds —
// a passkey/WebAuthn signer in production, ECDSA only in test mode. A production
// passkey has no exportable key, so this raw-ECDSA DTO field is a non-key
// placeholder the mobile prover ignores (bare hex — the DTO wants no 0x prefix).
const SIGNING_KEY_PASSKEY_SENTINEL = "00".repeat(32)

/**
 * The device v4 prover. Runtime methods are the U6-gated seam — they throw the
 * device-gated error until the frozen v4 runtime is wired (v4 PXE + the account
 * signer + a RemoteTeeSigner from the manifest enclaveUrl). `isProvingAvailable`
 * returns false until the native v4 bb backend is packaged.
 */
export function makeDeviceV4Prover(): MobileV4Prover {
  const gated = (): never => {
    throw new Error(DEVICE_GATED)
  }
  return {
    getBlockNumber: async () => gated(),
    enumerateFrozenNotes: async () => gated(),
    buildProof: async () => gated(),
    isProvingAvailable: () => false,
  }
}

/** Non-secret request inputs sourced from the manifest + config. */
export interface DeviceExitConfig {
  nodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
}

/**
 * Assemble the ExitBundleRequest inputs. Non-secret routing comes from the frozen
 * manifest entry + config; `teeSecretKey` is the remote-signer sentinel; the
 * remaining key/stealth fields are the device-gated seam (see the trust-model
 * note above — `signingKey` is device-sourceable only for ECDSA test accounts).
 */
export function assembleExitRequestInputs(args: {
  frozen: GenerationManifestEntry
  config: DeviceExitConfig
}): ExitRequestInputs {
  const gated = (): never => {
    throw new Error(DEVICE_GATED)
  }
  return {
    frozen: args.frozen,
    nodeUrl: args.config.nodeUrl,
    l1RpcUrl: args.config.l1RpcUrl,
    l1ChainId: args.config.l1ChainId,
    // Remote TEE co-signature — not a device secret (see TEE_REMOTE_SENTINEL).
    teeSecretKey: TEE_REMOTE_SENTINEL,
    // Not a device key — the prover authorizes enumeration via the account's
    // on-device passkey/WebAuthn signer (raw ECDSA only in test mode).
    signingKey: SIGNING_KEY_PASSKEY_SENTINEL,
    // Aztec account secret (secure storage) — decrypts the frozen notes.
    get secretKey(): string {
      return gated()
    },
    get accountAddress(): string {
      return gated()
    },
    // Frozen ContractService's L2 AssertedToken address.
    get l2TokenAddress(): string {
      return gated()
    },
    // Client-side SIPA stealth L1 recipient of the exited ERC20.
    get l1Recipient(): string {
      return gated()
    },
  }
}
