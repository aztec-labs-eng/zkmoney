import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"

export function computePublishDaLogEmittedLengths(counts: {
  teeNotes: number
  requiredNullifiers: number
  withdrawalMessageHashes: number
  metadataFields: number
}): number[] {
  const componentLogEmittedLengths = (numItems: number): number[] => {
    if (numItems === 0) {
      return []
    }
    const itemsPerLog = PRIVATE_LOG_CIPHERTEXT_LEN
    const lengths: number[] = []
    for (let remaining = numItems; remaining > 0; remaining -= itemsPerLog) {
      lengths.push(1 + Math.min(remaining, itemsPerLog))
    }
    return lengths
  }
  return [
    ...componentLogEmittedLengths(counts.teeNotes),
    ...componentLogEmittedLengths(counts.requiredNullifiers),
    ...componentLogEmittedLengths(counts.withdrawalMessageHashes),
    1 + counts.metadataFields,
  ]
}
