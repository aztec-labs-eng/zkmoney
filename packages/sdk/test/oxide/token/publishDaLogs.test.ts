import { describe, it, expect } from "vitest"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import { computePublishDaLogEmittedLengths } from "../../../src/oxide/token/publishDaLogs.js"

// pnpm test src/../test/feePaymentMethod/publishDaLogs.test.ts
//
// Pins the TS mirror of the vendored oxide token's publish_da log chunking
// (vendor/oxide/noir-projects/oxide_token_contract/src/da.nr):
//  - each component chunks its items into payloads of at most PRIVATE_LOG_CIPHERTEXT_LEN,
//    each emitted as tag + payload (hence the leading 1 per log);
//  - an EMPTY component emits no log at all (chunk_to_log_payloads pushes nothing for zero
//    items and publish_da's emit loops run over what was prepared);
//  - the metadata log is always emitted: tag + the five TEEMetadata fields.
// The mirror sizes the finalize leg's expected private logs, so a vendor da.nr change must
// fail here rather than surfacing as a wrong log-length assertion at send time.

describe("computePublishDaLogEmittedLengths", () => {
  const META = 5

  it("emits nothing for empty components and always emits the metadata log", () => {
    expect(
      computePublishDaLogEmittedLengths({
        teeNotes: 0,
        requiredNullifiers: 0,
        withdrawalMessageHashes: 0,
        metadataFields: META,
      }),
    ).toEqual([1 + META])
  })

  it("chunks a claim's floor payload: one note, one required nullifier", () => {
    expect(
      computePublishDaLogEmittedLengths({
        teeNotes: 1,
        requiredNullifiers: 1,
        withdrawalMessageHashes: 0,
        metadataFields: META,
      }),
    ).toEqual([2, 2, 1 + META])
  })

  it("splits a component into ciphertext-sized chunks with a tag per log", () => {
    const n = PRIVATE_LOG_CIPHERTEXT_LEN + 3
    expect(
      computePublishDaLogEmittedLengths({
        teeNotes: n,
        requiredNullifiers: 0,
        withdrawalMessageHashes: 0,
        metadataFields: META,
      }),
    ).toEqual([1 + PRIVATE_LOG_CIPHERTEXT_LEN, 1 + 3, 1 + META])
  })

  it("an exact multiple fills its chunks with no empty trailing log", () => {
    const n = 2 * PRIVATE_LOG_CIPHERTEXT_LEN
    expect(
      computePublishDaLogEmittedLengths({
        teeNotes: 0,
        requiredNullifiers: n,
        withdrawalMessageHashes: 0,
        metadataFields: META,
      }),
    ).toEqual([1 + PRIVATE_LOG_CIPHERTEXT_LEN, 1 + PRIVATE_LOG_CIPHERTEXT_LEN, 1 + META])
  })
})
