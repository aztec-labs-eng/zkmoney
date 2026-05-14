/**
 * Stub for the HTTP-fronted enclave path. Wired in `createRelayerBackend` when
 * `TEE_BACKEND=remote`, but every signing method throws — the real
 * implementation lands when an enclave proxy + attestation endpoint exists
 * (oxide-integration.md §4 follow-up).
 *
 * Until then, production deploys must use `TEE_BACKEND=local` with the same
 * Grumpkin + secp256k1 key material an enclave would attest to. That's a
 * compromise — keys live in the relayer process, not behind a hardware root —
 * but it gets the protocol working end-to-end and the swap to a remote signer
 * is a single env-var flip plus instantiating this client.
 */

import type { ITEESigner } from "./ITEESigner.js"

const NOT_IMPLEMENTED = new Error(
  "RemoteTEESignerClient is not yet implemented — set TEE_BACKEND=local " +
    "for sandbox/testnet, or wire a real enclave attestation endpoint.",
)

export class RemoteTEESignerClient implements Partial<ITEESigner> {
  constructor(private readonly url: string) {
    void url
  }

  get publicKey(): never {
    throw NOT_IMPLEMENTED
  }
  get ethAddress(): never {
    throw NOT_IMPLEMENTED
  }
  get encryptionPublicKey(): never {
    throw NOT_IMPLEMENTED
  }
  get tokenAddress(): never {
    throw NOT_IMPLEMENTED
  }
  get bridgeContext(): never {
    throw NOT_IMPLEMENTED
  }
  withBridgeContext(): never {
    throw NOT_IMPLEMENTED
  }
  signTokenOperation(): never {
    throw NOT_IMPLEMENTED
  }
  signExitFinalization(): never {
    throw NOT_IMPLEMENTED
  }
  signFrozenExitFinalization(): never {
    throw NOT_IMPLEMENTED
  }
  signForcedExitFinalization(): never {
    throw NOT_IMPLEMENTED
  }
}
