import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import {
  decodeRequest,
  decodeResponse,
  encodeOkResponse,
  encodeRequest,
  parseParams,
} from "@oxide/oxide-lib/codec.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { SecpPublicKey } from "@oxide/oxide-lib/types.js"
import type { Page } from "@playwright/test"

export interface CardRecoverySignerMetadata {
  teeRegistry: string
  publicKeyX: string
  publicKeyY: string
  registrationLeafIndex: string
}
interface FixtureSigner extends RegisteredTeeSigner {
  readonly publicKey: SecpPublicKey
  readonly registrationLeafIndex: bigint
}

/** The test host rejects further operations after its owner closes the binding. */
export class CardRecoverySignerClosedError extends Error {
  constructor() {
    super("Fixture signer is closed")
    this.name = "CardRecoverySignerClosedError"
  }
}

/** Test transport to the fixture's actual signer. It does not establish encrypted transport or hardware attestation. */
export function cardRecoverySignerHost(signer: FixtureSigner) {
  let closed = false
  const metadata: CardRecoverySignerMetadata = {
    teeRegistry: signer.teeRegistry.toString(),
    publicKeyX: signer.publicKey.x.toString(),
    publicKeyY: signer.publicKey.y.toString(),
    registrationLeafIndex: signer.registrationLeafIndex.toString(),
  }
  return {
    metadata,
    close() {
      closed = true
    },
    async invoke(request: string): Promise<string> {
      if (closed) throw new CardRecoverySignerClosedError()
      const decoded = await decodeRequest(request)
      if (decoded.kind !== "plaintext" || decoded.method !== "signTokenOperation")
        throw new Error("Unsupported fixture signer method")
      const operation = await parseParams("signTokenOperation", decoded.params)
      const result = await signer.signTokenOperation(operation)
      if (
        result.publicKey.x.toString() !== metadata.publicKeyX ||
        result.publicKey.y.toString() !== metadata.publicKeyY ||
        result.registrationLeafIndex.toString() !== metadata.registrationLeafIndex
      )
        throw new Error("Fixture signer identity changed")
      return encodeOkResponse(result)
    },
  }
}

/** The browser receives public identity fields only. Host signing retains all existing validation. */
export function cardRecoveryBrowserSigner(
  metadata: CardRecoverySignerMetadata,
  invoke: (request: string) => Promise<string>,
): RegisteredTeeSigner {
  const unavailable = async (): Promise<never> => {
    throw new Error("Unsupported fixture signer method")
  }
  return {
    teeRegistry: EthAddress.fromString(metadata.teeRegistry),
    async signTokenOperation(operation) {
      const response = await invoke(encodeRequest("signTokenOperation", operation))
      const result = await decodeResponse("signTokenOperation", response)
      return {
        ...result,
        publicKey: {
          x: Buffer32.fromString(metadata.publicKeyX),
          y: Buffer32.fromString(metadata.publicKeyY),
        },
        registrationLeafIndex: BigInt(metadata.registrationLeafIndex),
      }
    },
    signWithdrawalFinalization: unavailable,
    signFrozenNotesRefundFinalization: unavailable,
    signFrozenDepositsRefundFinalization: unavailable,
    signUnprocessedDepositRefundFinalization: unavailable,
  }
}

export async function installCardRecoverySigner(page: Page, signer: FixtureSigner) {
  const host = cardRecoverySignerHost(signer)
  await page.exposeFunction("__cardRecoverySignTokenOperation", host.invoke)
  return {
    metadata: host.metadata,
    close() {
      host.close()
    },
  }
}
