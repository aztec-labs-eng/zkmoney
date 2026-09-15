/**
 * "Find my passkey by tag": the tag's installed credential read from L1, as one candidate for a
 * pinned sign-in, and the reading of a pinned sign-in that no anchor named. Nothing here decides
 * who enters; `enterWithPasskey`'s anchors do.
 */
import {
  MAX_PASSKEY_CANDIDATES,
  createOxideL1Reader,
  readPasskeyCredentialsByTag,
  type PasskeyCredentialCandidate,
  type PasskeyCredentialsByTag,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { resolveTagForCommit } from "../contacts/registryResolution"
import type { EnterResult } from "./oxideOnboarding"

export type PasskeyByTagLookup =
  | {
      kind: "resolved"
      tag: string
      /** The first installed key in on-chain order; `moreKeys` says others were skipped. */
      candidate: PasskeyCredentialCandidate
      l2Address: string
      moreKeys: boolean
    }
  | Exclude<PasskeyCredentialsByTag, { kind: "resolved" }>

/** The tag's passkey from L1, over a fresh manifest. A read that cannot reach the chain throws. */
export async function lookupPasskeyByTag(tag: string): Promise<PasskeyByTagLookup> {
  const l1 = createOxideL1Reader(l1PublicClient(getConfig()))
  const read = await readPasskeyCredentialsByTag(tag, {
    resolveTag: resolveTagForCommit,
    readAuthKeys: (account) => l1.readAuthKeys(account, MAX_PASSKEY_CANDIDATES),
  })
  if (read.kind !== "resolved") return read
  return {
    kind: "resolved",
    tag,
    candidate: read.candidates[0]!,
    l2Address: read.l2Address,
    moreKeys: read.candidates.length > 1,
  }
}

export type UnknownDiagnosis = "REGISTRY_UNANCHORED" | "PASSKEY_KEY_MISMATCH"

/**
 * Why a pinned sign-in ended `unknown`: a candidate derives the tag's account but no anchor named
 * it (the record could not be confirmed; worth a retry), or nothing the passkey derives is the
 * tag's account, which includes this browser's own record for the credential no longer reproducing.
 */
export function diagnoseUnknown(
  result: Extract<EnterResult, { reason: "unknown" }>,
  l2Address: string,
): UnknownDiagnosis {
  if (result.storedAddressMismatch) return "PASSKEY_KEY_MISMATCH"
  const wanted = l2Address.toLowerCase()
  const derivesIt = result.addresses?.some((address) => address.toLowerCase() === wanted)
  return derivesIt ? "REGISTRY_UNANCHORED" : "PASSKEY_KEY_MISMATCH"
}

/** The analytics code of each by-tag terminal outcome, keyed on the outcome, never on a display row. */
export const BY_TAG_FAILURE_CODES = {
  notFound: "bytag_tag_not_found",
  staleRollup: "bytag_stale_rollup",
  noKeyInstalled: "bytag_no_key_installed",
  unreadable: "bytag_key_unreadable",
  lookupFailed: "bytag_lookup_failed",
  promptClosed: "passkey_not_on_device",
  wrongCredential: "passkey_wrong_credential",
  REGISTRY_UNANCHORED: "registry_unanchored",
  PASSKEY_KEY_MISMATCH: "passkey_key_mismatch",
} as const
