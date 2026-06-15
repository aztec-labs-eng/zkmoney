/**
 * Remote enclave-attested TEE signer for the bridge-relayer.
 *
 * Connects to an oxide enclave proxy over HTTP (HPKE-sealed RPCs to the
 * enclave's static P-256 pubkey) and signs operations the on-chain
 * `TEEPortal` verifies against the registered binding. The relayer shares
 * the enclave with the mobile-side `loadTeeSigner` in
 * `packages/sdk/src/services/teeOperation.ts` — one enclave, one set of
 * registered keys, two callers.
 *
 * Wire model:
 *   - Static `connect(...)` builds a viem `TEEPortalContract` from
 *     `portalAddress`, calls `RemoteTeeSigner.connect(url, portal, opts)`,
 *     and wraps the result.
 *   - Every `TeeSigner` method delegates to the inner `RemoteTeeSigner`.
 *   - `portalContext` is supplied at construction time by the caller
 *     (`createRelayerBackend.ts`). The enclave bakes its OWN portal
 *     context at boot from `PORTAL_ADDRESS` / `L1_CHAIN_ID` /
 *     `L2_TOKEN_ADDRESS` / `ROLLUP_VERSION` env vars
 *     (`vendor/oxide/yarn-project/tee-enclave/src/start.ts`); the remote
 *     client has no API to renegotiate that. Caller is responsible for
 *     authoring an env config that matches the enclave deployment.
 *   - `withPortalContext(newContext)` does a deep-equality check against
 *     the stored context. Equal → returns `this` (no-op). Different →
 *     throws, because rebinding the wrapper would produce a "lying"
 *     `portalContext` while the enclave continues signing against its
 *     baked one.
 *
 * Connect failures (binding not found, PCR0 not approved, attestation
 * keys disagree with the binding, network timeout) propagate from
 * `RemoteTeeSigner.connect` and surface at the relayer's startup —
 * loud fail, no silent degradation.
 */

import type { EthAddress } from "@aztec/foundation/eth-address"
import type { ViemClient } from "@aztec/ethereum/types"
import type { Hex } from "viem"

import { TEEPortalContract } from "@oxide/l1-contracts/tee_portal.js"
import { RemoteTeeSigner } from "@oxide/oxide-client/remote_signer.js"
import type { P256PublicKey } from "@oxide/oxide-lib/encryption.js"
import type { PortalContext, SecpPublicKey } from "@oxide/oxide-lib/types.js"

import type { ITEESigner } from "./ITEESigner.js"

/**
 * Default timeout for `RemoteTeeSigner.connect()` and subsequent RPCs.
 * Mirrors the mobile-side default in
 * `packages/sdk/src/services/teeOperation.ts`. The oxide vendor default
 * (60s) is too long for a UI bootstrap; for a backend process we don't
 * have the same UX pressure but we keep the value aligned so both
 * callers share a single tuning knob if it needs to move.
 */
const DEFAULT_TEE_SIGNER_TIMEOUT_MS = 10_000

export interface RemoteTEESignerClientOptions {
  /** Override the connect + per-RPC timeout. Defaults to 10s. */
  timeoutMs?: number
}

/**
 * Deep-equality test for `PortalContext`. Compares stringified addresses
 * and primitive bigints; avoids surprises from `AztecAddress` /
 * `EthAddress` object identity.
 */
function portalContextsEqual(a: PortalContext, b: PortalContext): boolean {
  return (
    a.l1Portal.toString() === b.l1Portal.toString() &&
    a.l1ChainId === b.l1ChainId &&
    a.l2Portal.toString() === b.l2Portal.toString() &&
    a.rollupVersion === b.rollupVersion
  )
}

export class RemoteTEESignerClient implements ITEESigner {
  private constructor(
    private readonly inner: RemoteTeeSigner,
    private readonly _portalContext: PortalContext,
  ) {}

  /**
   * Connect to the enclave at `url`, build a `TEEPortalContract` against
   * `portalAddress` via `viemClient`, and run the on-chain
   * binding + PCR0 cross-check. The returned signer is bound to
   * `portalContext` — which the caller must populate with the real on-
   * chain values the enclave was deployed against.
   */
  static async connect(
    url: string,
    portalContext: PortalContext,
    viemClient: ViemClient,
    portalAddress: Hex | EthAddress,
    opts?: RemoteTEESignerClientOptions,
  ): Promise<RemoteTEESignerClient> {
    const portal = new TEEPortalContract(viemClient, portalAddress)
    const inner = await RemoteTeeSigner.connect(url, portal, {
      timeoutMs: opts?.timeoutMs ?? DEFAULT_TEE_SIGNER_TIMEOUT_MS,
    })
    return new RemoteTEESignerClient(inner, portalContext)
  }

  // ─── ITEESigner / TeeSigner getters ──────────────────────────────────

  get publicKey(): SecpPublicKey {
    return this.inner.publicKey
  }

  get ethAddress(): EthAddress {
    return this.inner.ethAddress
  }

  get encryptionPublicKey(): P256PublicKey {
    return this.inner.encryptionPublicKey
  }

  get portalContext(): PortalContext {
    return this._portalContext
  }

  // ─── PortalContext binding ───────────────────────────────────────────

  /**
   * Strict-equality variant of `withPortalContext`. The enclave's portal
   * context is baked at boot and the remote client has no API to
   * renegotiate it — rebinding to a different context would lie about
   * what the enclave actually signs for. Equal contexts return `this`
   * (idempotent for callers that rebind defensively); different contexts
   * throw.
   */
  withPortalContext(newContext: PortalContext): RemoteTEESignerClient {
    if (portalContextsEqual(newContext, this._portalContext)) {
      return this
    }
    throw new Error(
      "RemoteTEESignerClient: portalContext is baked at enclave boot and cannot be rebound. " +
        `Got l1Portal=${newContext.l1Portal.toString()}, l1ChainId=${newContext.l1ChainId}, ` +
        `l2Portal=${newContext.l2Portal.toString()}, rollupVersion=${newContext.rollupVersion}; ` +
        `expected l1Portal=${this._portalContext.l1Portal.toString()}, l1ChainId=${this._portalContext.l1ChainId}, ` +
        `l2Portal=${this._portalContext.l2Portal.toString()}, rollupVersion=${this._portalContext.rollupVersion}.`,
    )
  }

  // ─── TeeSigner signing methods (delegate to inner) ───────────────────

  signTokenOperation: RemoteTeeSigner["signTokenOperation"] = (...args) =>
    this.inner.signTokenOperation(...args)
  signWithdrawalFinalization: RemoteTeeSigner["signWithdrawalFinalization"] = (...args) =>
    this.inner.signWithdrawalFinalization(...args)
  signFrozenNotesRefundFinalization: RemoteTeeSigner["signFrozenNotesRefundFinalization"] =
    (...args) => this.inner.signFrozenNotesRefundFinalization(...args)
  signFrozenDepositRefundFinalization: RemoteTeeSigner["signFrozenDepositRefundFinalization"] =
    (...args) => this.inner.signFrozenDepositRefundFinalization(...args)
  signUnprocessedDepositRefundFinalization: RemoteTeeSigner["signUnprocessedDepositRefundFinalization"] =
    (...args) => this.inner.signUnprocessedDepositRefundFinalization(...args)
}
