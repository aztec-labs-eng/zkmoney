import { describe, expect, it, vi } from "vitest"
import { fixed } from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { l2TokenService } from "../../../src/features/token/l2TokenService"
import { pageTokenServices } from "../../../src/features/token/tokenServices"

const h = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  TokenService: { create: h.create },
}))
const L2_TOKEN = `0x${"2b".repeat(32)}`

const account = (address: string) =>
  ({ getAddress: () => ({ toString: () => address }) } as unknown as ObsidionAccount)

describe("a token's service", () => {
  it("is created once per account, and again after a failed create", async () => {
    const page = { tokenServices: pageTokenServices(fixed("wallet", {} as ObsidionWallet)) }
    const service = { id: "susds" }
    const down = new Error("node down")
    h.create.mockRejectedValueOnce(down).mockResolvedValue(service)

    await expect(l2TokenService(page, account("0xa"), L2_TOKEN)).rejects.toBe(down)
    expect(await l2TokenService(page, account("0xa"), L2_TOKEN)).toBe(service)
    expect(await l2TokenService(page, account("0xa"), L2_TOKEN)).toBe(service)
    expect(h.create).toHaveBeenCalledTimes(2)

    await l2TokenService(page, account("0xb"), L2_TOKEN)
    expect(h.create).toHaveBeenCalledTimes(3)
  })
})
