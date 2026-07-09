/**
 * Frozen v4 prover runtime logic (plan U3/U4/U5) — the version-agnostic
 * orchestration the device adapter (`mobileV4Prover`) composes with the real,
 * device-gated collaborators (the frozen v4 account + auth provider, a
 * RemoteTeeSigner, the @oxide/refund-proof builder). Every collaborator is
 * INJECTED so this logic is unit-testable with mocks and free of the
 * sdk-mobile-v4 snapshot import (whose v4 @aztec types can't cross into this
 * tree). The real injection is the device-gated seam; this logic is not.
 */
import type { MobileV4ProofMaterial } from "./v4StackDeps"

/**
 * U3 — the account signer used to authorize the note-enumeration simulation
 * (`token.withdraw(owner)` goes through the account entrypoint, which needs an
 * auth witness). Production passkey accounts have no exportable key, so they
 * authorize via the on-device WebAuthn signer; a raw ECDSA key exists only for
 * test accounts (`IS_TEST_ACCOUNT`).
 */
export type V4AuthMode = "webauthn" | "ecdsa"

export function selectV4AuthMode(isTestAccount: boolean): V4AuthMode {
  return isTestAccount ? "ecdsa" : "webauthn"
}

/**
 * U4 — connect a `RemoteTeeSigner` for the FROZEN portal. KTD2: one enclave
 * co-signs for whichever portal it is registered against, so bind the shared
 * oxide-manifest `enclaveUrl` (as `teeSignerSource` resolves it) to the frozen
 * `portalAddress`. `connect` is injected (the v4 oxide-client's
 * `RemoteTeeSigner.connect`), gated at the call site.
 */
export async function connectFrozenTeeSigner<TSigner>(args: {
  enclaveUrl: string
  frozenPortalAddress: string
  connect: (enclaveUrl: string, portal: string) => Promise<TSigner>
}): Promise<TSigner> {
  if (!args.enclaveUrl) {
    throw new Error("frozen TEE signer: manifest enclaveUrl is missing/blank")
  }
  if (!args.frozenPortalAddress) {
    throw new Error("frozen TEE signer: frozen portalAddress is missing")
  }
  return args.connect(args.enclaveUrl, args.frozenPortalAddress)
}

/**
 * U5 — assemble the raw proof material from the injected `@oxide/refund-proof`
 * builder and the exitable notes. The amount is the sum of the note amounts; the
 * proof/nullifiers/TEE co-signature come straight from the builder. The
 * DTO-mapping to `ExitBundleResult` happens in `v4StackDeps` (already tested).
 */
export async function buildV4ProofMaterial<TSigner, TNote extends { amount: bigint }>(args: {
  notes: ReadonlyArray<TNote>
  teeSigner: TSigner
  buildRefundProof: (
    teeSigner: TSigner,
    notes: ReadonlyArray<TNote>,
  ) => Promise<{
    proof: Uint8Array
    nullifiers: Array<{ toString(): string }>
    signature: { toString(): string }
  }>
}): Promise<MobileV4ProofMaterial> {
  const { proof, nullifiers, signature } = await args.buildRefundProof(args.teeSigner, args.notes)
  const amount = args.notes.reduce((sum, n) => sum + n.amount, 0n)
  return { amount, proof, nullifiers, signature }
}
