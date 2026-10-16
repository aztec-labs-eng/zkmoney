import { BaseError, ContractFunctionRevertedError, encodeErrorResult, parseAbi } from "viem"
import { describe, expect, it, vi } from "vitest"
import { lookupEnsAddress } from "../src/lib/ens"

const getEnsAddress = vi.fn()
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: () => ({ getEnsAddress }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 1, l1RpcUrl: "http://127.0.0.1:1" }),
}))

const abi = parseAbi(["error ResolverNotFound(bytes)", "error HttpError(uint16, string)"])
const reverted = (errorName: "ResolverNotFound" | "HttpError", args: readonly unknown[]) =>
  new BaseError("reverted", {
    cause: new ContractFunctionRevertedError({
      abi,
      functionName: "resolve",
      data: encodeErrorResult({ abi, errorName, args } as never),
    }),
  })

describe("lookupEnsAddress", () => {
  const ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"

  it("answers the address, or null when the name has none", async () => {
    getEnsAddress.mockResolvedValueOnce(ADDRESS).mockResolvedValueOnce(null)
    expect(await lookupEnsAddress("vitalik.eth")).toBe(ADDRESS)
    expect(await lookupEnsAddress("empty.eth")).toBeNull()
  })

  it("reads no resolver as no address, but a gateway failure as a failed lookup", async () => {
    getEnsAddress.mockRejectedValueOnce(reverted("ResolverNotFound", ["0x"]))
    expect(await lookupEnsAddress("nobody.eth")).toBeNull()
    getEnsAddress.mockRejectedValueOnce(reverted("HttpError", [404, "Not Found"]))
    await expect(lookupEnsAddress("alice.fkey.id")).rejects.toThrow()
  })
})
