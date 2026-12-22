import { Fr } from "@aztec-labs/aztec.js/fields"
import { envelopeUnopened, openMasterKey } from "@obsidion/front-core"
import {
  type PasskeyAssertResult,
  evidenceOf,
  parseAuthenticatorDataFlags,
  prfOutputsOf,
} from "@obsidion/passkey-web"
import type { Address } from "viem"

export interface BackupEnvelope {
  envelope: Uint8Array
  account: Address
  credentialId: string
}

function userVerified(assertion: PasskeyAssertResult): boolean {
  try {
    return parseAuthenticatorDataFlags(assertion.authenticatorData).userVerified
  } catch {
    return false
  }
}

export async function openBackupEnvelope(
  assertion: PasskeyAssertResult,
  backup: BackupEnvelope,
): Promise<Fr> {
  if (!userVerified(assertion)) throw envelopeUnopened("unverified")
  const masterKey = await openMasterKey({
    envelope: backup.envelope,
    prf: prfOutputsOf(evidenceOf(assertion)),
    account: backup.account,
    credentialId: backup.credentialId,
  })
  return Fr.fromBuffer(Buffer.from(masterKey))
}
