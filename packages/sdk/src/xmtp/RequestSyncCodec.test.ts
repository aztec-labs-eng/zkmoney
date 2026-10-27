import { describe, it, expect } from "vitest"
import {
  CodecDecodeError,
  REQUEST_SYNC_MAX_ROWS,
  RequestSyncCodec,
  RequestSyncContentTypeId,
} from "./index.js"

const CODEC = new RequestSyncCodec()

describe("RequestSyncCodec", () => {
  it("renders the obsidion.xyz/request-sync:1.0 identifier", () => {
    const t = RequestSyncContentTypeId
    expect(`${t.authorityId}/${t.typeId}:${t.versionMajor}.${t.versionMinor}`).toBe(
      "obsidion.xyz/request-sync:1.0",
    )
  })

  it("round-trips a batch of rows and never pushes", () => {
    const content = { version: 1 as const, requests: [{ id: "a", status: "pending" }] }
    const encoded = CODEC.encode(content)
    expect(CODEC.decode(encoded)).toEqual(content)
    expect(encoded.fallback).toBe("Payment request sync")
    expect(CODEC.shouldPush(content)).toBe(false)
  })

  it("rejects an empty batch, an oversized batch and an unknown version", () => {
    const bytes = (value: unknown) => ({
      type: RequestSyncContentTypeId,
      parameters: {},
      content: new TextEncoder().encode(JSON.stringify(value)),
    })
    const rows = Array.from({ length: REQUEST_SYNC_MAX_ROWS + 1 }, (_, i) => ({ id: `${i}` }))
    expect(() => CODEC.decode(bytes({ version: 1, requests: [] }))).toThrow(CodecDecodeError)
    expect(() => CODEC.decode(bytes({ version: 1, requests: rows }))).toThrow(CodecDecodeError)
    expect(() => CODEC.decode(bytes({ version: 2, requests: [{ id: "a" }] }))).toThrow(
      CodecDecodeError,
    )
  })
})
