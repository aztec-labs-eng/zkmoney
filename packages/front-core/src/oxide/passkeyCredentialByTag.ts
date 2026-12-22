import type { Address, Hex } from "viem"
import type { AuthKeyEntry } from "@obsidion/l1-contracts/account.js"

import type { RegistryTagResolution } from "../core/services/RegistryTagResolver"
import { WalletError } from "../engine/errors"
import type { BoundedAuthKeys } from "./oxideRegistration"
import { metadataToCredentialId } from "./oxideWebAuthn"
import { matchKind, parseKeyMetadata, type ParsedKeyMetadata } from "./passkeyEnvelope"

export const MAX_PASSKEY_CANDIDATES = 8

export interface InstalledPasskey {
  pubkeyHex: string
  metadata: Hex
  parsed: ParsedKeyMetadata
}

export type PasskeyCredentialsByTag =
  | {
      kind: "resolved"
      account: Address
      l2Address: string
      keys: InstalledPasskey[]
      complete: boolean
      authKeyCount: number
    }
  | { kind: "notFound" }
  | { kind: "staleRollup" }
  | { kind: "noKeyInstalled"; account: Address }
  | { kind: "unreadable"; account: Address; complete: boolean }

export interface PasskeyCredentialsByTagDeps {
  resolveTag: (tag: string) => Promise<RegistryTagResolution>
  readAuthKeys: (account: Address) => Promise<BoundedAuthKeys>
}

export function authKeyPubkeyHex(entry: AuthKeyEntry): string | undefined {
  const pubkeyHex = `${entry.key.qx.slice(2)}${entry.key.qy.slice(2)}`.toLowerCase()
  return pubkeyHex.length === 128 ? pubkeyHex : undefined
}

export function installedPasskeyOf(entry: AuthKeyEntry): InstalledPasskey | undefined {
  const pubkeyHex = authKeyPubkeyHex(entry)
  if (!pubkeyHex) return undefined
  return { pubkeyHex, metadata: entry.metadata, parsed: parseKeyMetadata(entry.metadata) }
}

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

export function candidateCredentialIds(keys: readonly InstalledPasskey[]): string[] {
  return installedCredentials(keys).map((c) => c.credentialId)
}

export type InstalledCredential = { credentialId: string; backup: boolean; key: InstalledPasskey }

export function installedCredentials(keys: readonly InstalledPasskey[]): InstalledCredential[] {
  const out: InstalledCredential[] = []
  for (const key of keys) {
    const { parsed } = key
    if (parsed.kind === "unknown") continue
    if (parsed.kind === "credential-id") {
      out.push({ credentialId: parsed.credentialId, backup: false, key })
    } else {
      const backup = parsed.credentialId !== undefined
      out.push({
        credentialId: parsed.credentialId ?? metadataToCredentialId(key.metadata),
        backup,
        key,
      })
    }
  }
  return out
}

export async function readPasskeyCredentialsByTag(
  tag: string,
  deps: PasskeyCredentialsByTagDeps,
): Promise<PasskeyCredentialsByTag> {
  let resolution: RegistryTagResolution
  try {
    resolution = await deps.resolveTag(tag)
  } catch (err) {
    if (err instanceof WalletError && err.code === "name.invalid") return { kind: "notFound" }
    throw err
  }
  if (resolution.status === "notFound") return { kind: "notFound" }
  if (resolution.status === "staleRollup") return { kind: "staleRollup" }

  const account = resolution.account as Address
  const { entries, authKeyCount } = await deps.readAuthKeys(account)
  if (authKeyCount === 0) return { kind: "noKeyInstalled", account }
  const complete = authKeyCount <= Math.min(entries.length, MAX_PASSKEY_CANDIDATES)

  const keys = entries
    .slice(0, MAX_PASSKEY_CANDIDATES)
    .map(installedPasskeyOf)
    .filter((key): key is InstalledPasskey => key !== undefined)
  if (!keys.some((k) => k.parsed.kind !== "unknown")) {
    return { kind: "unreadable", account, complete }
  }
  return {
    kind: "resolved",
    account,
    l2Address: resolution.l2Address,
    keys,
    complete: complete && keys.length === Math.min(entries.length, MAX_PASSKEY_CANDIDATES),
    authKeyCount,
  }
}
