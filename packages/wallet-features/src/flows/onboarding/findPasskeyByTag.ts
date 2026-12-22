import {
  answeringKey,
  readPasskeyCredentialsByTag,
  type InstalledPasskey,
  type Page,
  type PageChainCore,
  type PasskeyCredentialsByTag,
} from "@obsidion/front-core/headless"
import type { Address } from "viem"
import { resolveSignInTagForCommit } from "../contacts/registryResolution"
import type { EnterResult } from "./oxideOnboarding"

export type TagPage = Pick<Page, "readAuthKeys"> & { chain: Pick<PageChainCore, "resolveTag"> }

export type PasskeyByTagLookup =
  | {
      kind: "resolved"
      tag: string
      account: Address
      l2Address: string
      keys: InstalledPasskey[]
      moreKeys: boolean
    }
  | { kind: "inconclusive"; tag: string; account: Address }
  | { kind: "notFound"; listed?: readonly string[] }
  | Exclude<PasskeyCredentialsByTag, { kind: "resolved" | "notFound" }>

const readByTag = (page: TagPage, tag: string, resolveTag: typeof resolveSignInTagForCommit) =>
  readPasskeyCredentialsByTag(tag, {
    resolveTag: (t) => resolveTag(page, t),
    readAuthKeys: (account) => page.readAuthKeys(account),
  })

export async function lookupPasskeyByTag(
  tag: string,
  options: {
    page: TagPage
    resolveTag?: typeof resolveSignInTagForCommit
    listed?: (tag: string) => Promise<readonly string[]>
  },
): Promise<PasskeyByTagLookup> {
  const read = await readByTag(options.page, tag, options.resolveTag ?? resolveSignInTagForCommit)
  if (read.kind === "notFound" && options.listed) {
    const listed = await options.listed(tag)
    return listed.length > 0 ? { kind: "notFound", listed } : read
  }
  if (read.kind !== "resolved") return read
  if (!read.complete) return { kind: "inconclusive", tag, account: read.account }
  return {
    kind: "resolved",
    tag,
    account: read.account,
    l2Address: read.l2Address,
    keys: read.keys,
    moreKeys: read.authKeyCount > 1,
  }
}

export interface MissEvidence {
  credentialId: string
  pubkey: string
  addresses: readonly string[]
}

export type MissDiagnosis =
  | "REGISTRY_UNANCHORED"
  | "NOT_REPRODUCED_HERE"
  | "DIFFERENT_PASSKEY"
  | "INCONCLUSIVE"
  | "notFound"
  | "staleRollup"
  | "noKeyInstalled"
  | "unreadable"

export async function diagnoseMiss(
  evidence: MissEvidence,
  tag: string,
  page: TagPage,
): Promise<MissDiagnosis> {
  const read = await readByTag(page, tag, resolveSignInTagForCommit)
  if (read.kind === "unreadable") return read.complete ? "unreadable" : "INCONCLUSIVE"
  if (read.kind !== "resolved") return read.kind
  const wantedKey = evidence.pubkey.toLowerCase().replace(/^0x/, "")
  const answer = answeringKey(read.keys, evidence.credentialId)
  const match = answer && answer.key.pubkeyHex === wantedKey
  if (!match) return read.complete ? "DIFFERENT_PASSKEY" : "INCONCLUSIVE"
  const account = read.l2Address.toLowerCase()
  const reproduces = evidence.addresses.some((a) => a.toLowerCase() === account)
  return reproduces ? "REGISTRY_UNANCHORED" : "NOT_REPRODUCED_HERE"
}

export type UnknownDiagnosis =
  | "REGISTRY_UNANCHORED"
  | "PASSKEY_KEY_MISMATCH"
  | "LOCAL_COPY_WRONG_KEY"

export interface PinnedEvidence {
  laptop: boolean
  moreKeys: boolean
}

export function diagnoseUnknown(
  result: Extract<EnterResult, { reason: "unknown" }>,
  l2Address: string,
  evidence?: PinnedEvidence,
): UnknownDiagnosis {
  if (result.storedAddressMismatch) return "PASSKEY_KEY_MISMATCH"
  const wanted = l2Address.toLowerCase()
  const derivesIt = result.addresses?.some((address) => address.toLowerCase() === wanted)
  if (derivesIt) return "REGISTRY_UNANCHORED"
  const localCopyWrongKey =
    evidence?.laptop === true &&
    !evidence.moreKeys &&
    result.observed?.attachment === "platform" &&
    (result.addresses?.length ?? 0) >= 2
  return localCopyWrongKey ? "LOCAL_COPY_WRONG_KEY" : "PASSKEY_KEY_MISMATCH"
}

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
  LOCAL_COPY_WRONG_KEY: "bytag_local_copy_wrong_key",
  NOT_REPRODUCED_HERE: "bytag_not_reproduced_here",
  DIFFERENT_PASSKEY: "bytag_different_passkey",
  INCONCLUSIVE: "bytag_inconclusive",
} as const
