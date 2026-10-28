/**
 * Pot keys published beside names, so a pot can seat a member who has not joined anything yet. Each
 * account publishes one record: its pot-signing pubkey, personal-signed by its bootstrap key and
 * signed back by the pot key. The host is untrusted: a reader accepts a record only when its signer
 * is the bootstrap owner the Registry names for the tag, the same anchor every messaging gate uses.
 */
import { recoverMessageAddress, type Hex } from "viem"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { potKeyPreimage } from "@obsidion/core/constants"
import {
  derivePotSigningPubkey,
  encodePotPubkey,
  signPotKeyBinding,
  verifyPotKeyBinding,
} from "@obsidion/sdk"

import {
  TagValidationError,
  type RegistryTagResolution,
} from "../core/services/RegistryTagResolver"
import { deriveBootstrapKey } from "./oxideAccountKeys"

/** The wire record account-service stores under `bootstrap`. */
export interface PotKeyRecord {
  /** Lowercased bootstrap EOA. */
  bootstrap: string
  chainId: number
  /** `encodePotPubkey` form. */
  pubkey: string
  /** Bootstrap personal_sign over `potKeyPreimage(chainId, pubkey)`. */
  signature: Hex
  /** Pot-key Schnorr over `computePotKeyBindingMessage`. */
  keySignature: string
}

export interface PublishedPotKey {
  l2Address: string
  pubkey: string
}

const ADDRESS = /^0x[0-9a-f]{40}$/
const PUBKEY = /^0x[0-9a-f]{128}$/

export async function signPotKeyRecord(masterSecret: Fr, chainId: number): Promise<PotKeyRecord> {
  const bootstrap = deriveBootstrapKey(masterSecret)
  const pubkey = encodePotPubkey(await derivePotSigningPubkey(masterSecret))
  const [signature, keySignature] = await Promise.all([
    bootstrap.signMessage({ message: potKeyPreimage(chainId, pubkey) }),
    signPotKeyBinding({ masterSecret, chainId, bootstrap: bootstrap.address }),
  ])
  return { bootstrap: bootstrap.address.toLowerCase(), chainId, pubkey, signature, keySignature }
}

/** True only for a record `bootstrap` signed for `chainId`, carrying a key that signed it back. */
export async function verifyPotKeyRecord(
  record: unknown,
  expected: { bootstrap: string; chainId: number },
): Promise<boolean> {
  if (typeof record !== "object" || record === null) return false
  const r = record as Partial<PotKeyRecord>
  if (
    typeof r.bootstrap !== "string" ||
    !ADDRESS.test(r.bootstrap) ||
    r.bootstrap !== expected.bootstrap.toLowerCase() ||
    r.chainId !== expected.chainId ||
    typeof r.pubkey !== "string" ||
    !PUBKEY.test(r.pubkey) ||
    typeof r.signature !== "string" ||
    typeof r.keySignature !== "string"
  ) {
    return false
  }
  const signer = await recoverMessageAddress({
    message: potKeyPreimage(r.chainId, r.pubkey),
    signature: r.signature,
  }).catch(() => null)
  if (signer?.toLowerCase() !== r.bootstrap) return false
  return verifyPotKeyBinding({
    chainId: r.chainId,
    bootstrap: r.bootstrap,
    pubkey: r.pubkey,
    signature: r.keySignature,
  })
}

export interface PublishedPotKeyDeps {
  resolveTag: (tag: string) => Promise<RegistryTagResolution>
  /** The stored record for a bootstrap, null when none is. Throws on transport failure. */
  fetchRecord: (bootstrap: string) => Promise<unknown | null>
  chainId: number
}

/**
 * The tag's published pot key, seated at its live Registry address. Null for a tag that does not
 * resolve, has no record, or whose record fails verification; throws on transport failure.
 */
export async function resolvePublishedPotKey(
  tag: string,
  deps: PublishedPotKeyDeps,
): Promise<PublishedPotKey | null> {
  let resolution: RegistryTagResolution
  try {
    resolution = await deps.resolveTag(tag)
  } catch (err) {
    if (err instanceof TagValidationError) return null
    throw err
  }
  if (resolution.status !== "resolved") return null
  const bootstrap = resolution.xmtpAddress.toLowerCase()
  const record = await deps.fetchRecord(bootstrap)
  if (!record) return null
  if (!(await verifyPotKeyRecord(record, { bootstrap, chainId: deps.chainId }))) return null
  return { l2Address: resolution.l2Address, pubkey: (record as PotKeyRecord).pubkey }
}
