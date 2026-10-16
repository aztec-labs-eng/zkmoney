import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import { L1AddressLabel } from "../src/ui/L1AddressLabel"
import { shortAddr } from "../src/ui/format"

const getEnsName = vi.fn()
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: () => ({ getEnsName }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 1, l1RpcUrl: "http://127.0.0.1:1" }),
}))

// Lookups are cached per address, so each case takes its own.
const addr = (digit: number) => `0x${String(digit).repeat(40)}`

async function label(...addresses: string[]): Promise<string> {
  const container = document.createElement("div")
  await act(async () =>
    createRoot(container).render(addresses.map((a, i) => <L1AddressLabel key={i} address={a} />)),
  )
  return container.textContent ?? ""
}

describe("L1AddressLabel", () => {
  it.each([
    ["shows a normalized primary name", 1, "vitalik.eth", "vitalik.eth"],
    ["drops a name normalization changes", 2, "Vitalik.eth", shortAddr(addr(2))],
    ["drops a confusable name", 3, "vіtalik.eth", shortAddr(addr(3))],
    ["falls back on no name", 4, null, shortAddr(addr(4))],
  ])("%s", async (_, digit, name, shown) => {
    getEnsName.mockResolvedValueOnce(name)
    expect(await label(addr(digit))).toBe(shown)
  })

  it("falls back when the lookup fails", async () => {
    getEnsName.mockRejectedValueOnce(new Error("rpc down"))
    expect(await label(addr(5))).toBe(shortAddr(addr(5)))
  })

  it("looks an address up once however many labels show it", async () => {
    getEnsName.mockClear().mockResolvedValue("nick.eth")
    expect(await label(addr(6), addr(6))).toBe("nick.ethnick.eth")
    expect(getEnsName).toHaveBeenCalledTimes(1)
  })
})
