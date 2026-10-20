/**
 * The passkeys a tag's account installed, read back from L1 so a browser that cannot enumerate the
 * passkey can ask for it by credential id, and so a sign-in derives the address with the account's
 * full key set. Registration writes the sign-up key with the credential id's raw bytes as
 * `metadata` (`credentialIdToMetadata`); a backup key carries oxide's prefixed layout
 * (`passkeyEnvelope.ts`). Nothing here is trusted: the caller pins the credential and the anchors
 * still decide which account the passkey opens.
 */

import type { Address, Hex } from "viem"
import type { AuthKeyEntry } from "@oxide/l1-contracts"

import {
  TagValidationError,
  type RegistryTagResolution,
} from "../core/services/RegistryTagResolver"
import type { BoundedAuthKeys } from "./oxideRegistration"
import { matchKind, parseKeyMetadata, type ParsedKeyMetadata } from "./passkeyEnvelope"

/** A credential id shorter than this is not one any admitted authenticator mints. */
const MIN_CREDENTIAL_ID_BYTES = 16
/** WebAuthn's ceiling on a credential id. */
const MAX_CREDENTIAL_ID_BYTES = 1023
/** Output cap, and the bound the caller's key read should honour. */
export const MAX_PASSKEY_CANDIDATES = 8

/** What the pinned assertion needs: the id to ask for and the key the answer must carry. */
export interface PasskeyCredentialCandidate {
  /** base64url, no padding — the form WebAuthn and the identity map use. */
  credentialId: string
  /** Raw 64-byte `x‖y` as lowercase hex without `0x`, the form the auth service compares. */
  pubkeyHex: string
}

/** One installed key with its metadata as read and as classified. */
export interface InstalledPasskey {
  /** Raw 64-byte `x‖y` as lowercase hex without `0x`. */
  pubkeyHex: string
  metadata: Hex
  parsed: ParsedKeyMetadata
}

export type PasskeyCredentialsByTag =
  | {
      kind: "resolved"
      account: Address
      l2Address: string
      /** In on-chain order, at most {@link MAX_PASSKEY_CANDIDATES}. */
      candidates: PasskeyCredentialCandidate[]
      /** Every key read, in on-chain order, whatever its metadata. */
      keys: InstalledPasskey[]
      /** Whether the read covered every installed key: false when the account has more than were read. */
      complete: boolean
      /** The account's total installed key count, eligible or not. */
      authKeyCount: number
    }
  /** Unregistered or invalid tag. */
  | { kind: "notFound" }
  /** Registered on an earlier rollup version. */
  | { kind: "staleRollup" }
  /** The account holds no auth key. */
  | { kind: "noKeyInstalled"; account: Address }
  /** Keys exist, none read carries an eligible credential id; `complete` says whether more went unread. */
  | { kind: "unreadable"; account: Address; complete: boolean }

export interface PasskeyCredentialsByTagDeps {
  resolveTag: (tag: string) => Promise<RegistryTagResolution>
  /** The counted key read, expected to return at most {@link MAX_PASSKEY_CANDIDATES} entries. */
  readAuthKeys: (account: Address) => Promise<BoundedAuthKeys>
}

/**
 * The byte inverse of `credentialIdToMetadata`: raw bytes as `0x`-hex → base64url without padding.
 * Throws on empty, unprefixed or malformed hex. Eligibility is not judged here.
 */
export function metadataToCredentialId(metadata: Hex): string {
  const raw = metadata.startsWith("0x") ? metadata.slice(2) : undefined
  if (!raw || raw.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(raw)) {
    throw new Error("metadataToCredentialId: not a non-empty 0x-hex byte string")
  }
  // Some Buffer polyfills lack the "base64url" encoding, so go through "base64" and swap.
  return Buffer.from(raw, "hex")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

/** The entry's key as raw 64-byte `x‖y` lowercase hex without `0x`, or undefined when it is not 64 bytes. */
export function authKeyPubkeyHex(entry: AuthKeyEntry): string | undefined {
  const pubkeyHex = `${entry.key.qx.slice(2)}${entry.key.qy.slice(2)}`.toLowerCase()
  return pubkeyHex.length === 128 ? pubkeyHex : undefined
}

/** The entry as a candidate, or undefined when its metadata is not an eligible credential id. */
export function authKeyToCandidate(entry: AuthKeyEntry): PasskeyCredentialCandidate | undefined {
  // Bounds first: an oversized entry is never decoded.
  const bytes = (entry.metadata.length - 2) / 2
  if (bytes < MIN_CREDENTIAL_ID_BYTES || bytes > MAX_CREDENTIAL_ID_BYTES) return undefined
  let credentialId: string
  try {
    credentialId = metadataToCredentialId(entry.metadata)
  } catch {
    return undefined
  }
  const pubkeyHex = authKeyPubkeyHex(entry)
  if (!pubkeyHex) return undefined
  return { credentialId, pubkeyHex }
}

/**
 * The entry the assertion's credential answers for, and how it names it: `raw` when the metadata
 * is the id's own bytes (a root key), `hash` when oxide's prefix carries its hash (a backup key).
 * Every entry is tried for a raw match before any for a hash match.
 */
export function answeringKey(
  keys: readonly InstalledPasskey[],
  credentialId: string,
): { key: InstalledPasskey; by: "raw" | "hash" } | undefined {
  for (const by of ["raw", "hash"] as const) {
    const key = keys.find((k) => matchKind(k.metadata, credentialId) === by)
    if (key) return { key, by }
  }
  return undefined
}

/**
 * Tag → the account's passkey candidates. A `TagValidationError` is `notFound`; transport failures
 * from either read propagate. Scans the returned keys in order, skipping ineligible entries, until
 * it holds {@link MAX_PASSKEY_CANDIDATES} or the array ends.
 */
export async function readPasskeyCredentialsByTag(
  tag: string,
  deps: PasskeyCredentialsByTagDeps,
): Promise<PasskeyCredentialsByTag> {
  let resolution: RegistryTagResolution
  try {
    resolution = await deps.resolveTag(tag)
  } catch (err) {
    if (err instanceof TagValidationError) return { kind: "notFound" }
    throw err
  }
  if (resolution.status === "notFound") return { kind: "notFound" }
  if (resolution.status === "staleRollup") return { kind: "staleRollup" }

  const account = resolution.account as Address
  const { entries, authKeyCount } = await deps.readAuthKeys(account)
  if (authKeyCount === 0) return { kind: "noKeyInstalled", account }
  // The read covered every key only when the account holds no more than were returned.
  const complete = authKeyCount <= entries.length

  const candidates: PasskeyCredentialCandidate[] = []
  for (const entry of entries) {
    if (candidates.length >= MAX_PASSKEY_CANDIDATES) break
    const candidate = authKeyToCandidate(entry)
    if (candidate) candidates.push(candidate)
  }
  if (candidates.length === 0) return { kind: "unreadable", account, complete }
  const keys: InstalledPasskey[] = []
  for (const entry of entries.slice(0, MAX_PASSKEY_CANDIDATES)) {
    const pubkeyHex = authKeyPubkeyHex(entry)
    if (pubkeyHex)
      keys.push({ pubkeyHex, metadata: entry.metadata, parsed: parseKeyMetadata(entry.metadata) })
  }
  return {
    kind: "resolved",
    account,
    l2Address: resolution.l2Address,
    candidates,
    keys,
    // A key that is not 64 bytes cannot be a set member, so the set read is not whole.
    complete: complete && keys.length === Math.min(entries.length, MAX_PASSKEY_CANDIDATES),
    authKeyCount,
  }
}
