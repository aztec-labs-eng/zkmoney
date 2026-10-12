import { describe, expect, it, vi } from "vitest"
import { zeroAddress, type Address, type Hex, type PublicClient } from "viem"

import { createNameRegisteredReader } from "../src/clients.js"

const REGISTRY = `0x${"11".repeat(20)}` as Address
const NAME_HASH = `0x${"22".repeat(32)}` as Hex

describe("createNameRegisteredReader", () => {
  it("reads the name's owner from the registry and treats the zero address as free", async () => {
    const readContract = vi.fn()
    const read = createNameRegisteredReader({ readContract } as unknown as PublicClient, REGISTRY)
    readContract.mockResolvedValueOnce(zeroAddress).mockResolvedValueOnce(`0x${"33".repeat(20)}`)
    expect(await read(NAME_HASH)).toBe(false)
    expect(await read(NAME_HASH)).toBe(true)
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: REGISTRY, functionName: "ownerOf", args: [NAME_HASH] }),
    )
  })

  it("passes a failed read through", async () => {
    const readContract = vi.fn().mockRejectedValue(new Error("rpc down"))
    const read = createNameRegisteredReader({ readContract } as unknown as PublicClient, REGISTRY)
    await expect(read(NAME_HASH)).rejects.toThrow("rpc down")
  })
})
