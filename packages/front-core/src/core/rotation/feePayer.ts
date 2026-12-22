import type { FeePayerEntry, RecoveryMetadata } from "@obsidion/sdk"

export type { FeePayerEntry }

export type FeePayerRecord = Pick<RecoveryMetadata, "l2Address" | "pubkey" | "feePayer">

export const feePayerKey = (fpc: string): string => fpc.toLowerCase()

export function feePayerEntry(record: FeePayerRecord, fpc: string): FeePayerEntry | undefined {
  return record.feePayer?.[feePayerKey(fpc)]
}

export function withFeePayer(
  record: FeePayerRecord,
  fpc: string,
  entry: FeePayerEntry,
): Record<string, FeePayerEntry> {
  return { ...record.feePayer, [feePayerKey(fpc)]: entry }
}

export async function discoverFeePayer(
  keys: readonly string[],
  probe: (passkey: string) => Promise<{ address: string; subscribed: boolean }>,
): Promise<FeePayerEntry | undefined> {
  for (const passkey of keys) {
    const { address, subscribed } = await probe(passkey)
    if (subscribed) return { address, passkey }
  }
  return undefined
}
