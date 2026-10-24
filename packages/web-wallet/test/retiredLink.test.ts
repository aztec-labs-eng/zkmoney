// @vitest-environment node
/** A link made on an earlier rollup of this chain reads as retired, without a status read that would refuse it. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { closedLinkMessage } from "../src/features/paylink/claimWindow"

const CHAIN = 11155111
const ROLLUP = "6"

const params = vi.hoisted(() => ({ chainId: 0, rollupVersion: 0 }))
const isPaylinkClaimed = vi.fn(async () => true)

vi.stubGlobal("location", { origin: "https://wallet.test" })
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: Network.SANDBOX, l1ChainId: CHAIN, profileRollupVersion: ROLLUP }),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({}) }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: () => ({ paylinkType: "direct", ...params }),
  PaylinkService: class {
    isPaylinkClaimed = isPaylinkClaimed
  },
}))

const { decodeLink, viewLink } = await import("../src/features/paylink/sponsoredPaylink")
const deps = { wallet: {}, contractService: {} } as never

describe("a link from an earlier rollup", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(params, { chainId: CHAIN, rollupVersion: 5 })
  })

  it("decodes as retired", () => {
    expect(decodeLink("frag").status).toBe("retired")
  })

  it("reads as retired without asking the chain", async () => {
    expect((await viewLink(deps, "frag")).status).toBe("retired")
    expect(isPaylinkClaimed).not.toHaveBeenCalled()
  })

  it("says where its funds go", () => {
    expect(closedLinkMessage("retired")).toMatch(/retired.*back to the sender/)
  })

  it("is not retired on this rollup", async () => {
    params.rollupVersion = Number(ROLLUP)
    expect(decodeLink("frag").status).toBe("unclaimed")
    expect((await viewLink(deps, "frag")).status).toBe("claimed")
  })

  it("is not retired for another L1 chain, which the status read refuses", () => {
    params.chainId = 1
    expect(decodeLink("frag").status).toBe("unclaimed")
  })
})
