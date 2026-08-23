import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import {
  requestIdToTransferMeta,
  transferMetaRequestId,
  tryRequestIdToTransferMeta,
} from "../src/services/transferMeta.js"

describe("transferMeta", () => {
  it("round-trips a request id through meta[0]", () => {
    const id = Fr.random().toString()
    const meta = requestIdToTransferMeta(id)
    expect(meta).toHaveLength(TRANSFER_META_LEN)
    expect(meta.slice(1).every((f) => f.isZero())).toBe(true)
    expect(transferMetaRequestId(meta)).toBe(id.toLowerCase())
    expect(transferMetaRequestId(meta.map((f) => f.toBigInt()))).toBe(id.toLowerCase())
  })

  it("reads an all-zero meta as no request", () => {
    expect(transferMetaRequestId(new Array(TRANSFER_META_LEN).fill(0n))).toBeUndefined()
    expect(transferMetaRequestId(undefined)).toBeUndefined()
  })

  it("rejects a non-field id", () => {
    expect(() => requestIdToTransferMeta("req-123-abc")).toThrow()
  })

  it("tolerant variant degrades a non-field id to no meta instead of throwing", () => {
    expect(tryRequestIdToTransferMeta("req-123-abc")).toBeUndefined()
    const id = Fr.random().toString()
    expect(transferMetaRequestId(tryRequestIdToTransferMeta(id))).toBe(id.toLowerCase())
  })
})
