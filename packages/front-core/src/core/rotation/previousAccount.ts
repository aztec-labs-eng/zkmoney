import { normalizePubkeyHex, type RecoveryMetadata } from "@obsidion/sdk"

function normalKey(hex: string): string | undefined {
  try {
    return normalizePubkeyHex(hex)
  } catch {
    return undefined
  }
}

export function previousRootKey(
  record: Pick<RecoveryMetadata, "pubkey" | "isMskRoot" | "passkeySet">,
): string | undefined {
  const own = normalKey(record.pubkey)
  const [a, b, ...rest] = record.passkeySet?.map(normalKey) ?? []
  if (!own || !a || !b || rest.length > 0 || a === b) return undefined
  if (own !== a && own !== b) return undefined
  if (record.isMskRoot) return own
  return own === a ? b : a
}

export function identityRootKey(
  record: Pick<RecoveryMetadata, "pubkey" | "isMskRoot" | "passkeySet">,
): string | undefined {
  if ((record.passkeySet?.length ?? 1) <= 1) return normalKey(record.pubkey)
  return previousRootKey(record)
}

export const isDust = (amount: bigint, dust: bigint): boolean => amount < dust
