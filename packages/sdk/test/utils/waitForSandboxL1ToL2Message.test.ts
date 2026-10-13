import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { GasFees } from "@aztec/stdlib/gas"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"

const h = vi.hoisted(() => ({ ready: vi.fn(), debug: vi.fn(), warp: vi.fn(), fill: vi.fn() }))
vi.mock("@aztec/aztec.js/messaging", () => ({ isL1ToL2MessageReady: h.ready }))
vi.mock("@aztec/stdlib/interfaces/client", () => ({ createAztecNodeDebugClient: h.debug }))
vi.mock("@aztec/noir-contracts.js/FeeJuice", () => ({
  FeeJuiceContract: { at: () => ({ methods: { check_balance: () => ({ send: h.fill }) } }) },
}))

const { waitForSandboxL1ToL2Message } = await import("../../src/utils/helper.js")

let block = 0
const wallet = {
  node: {
    getNodeInfo: async () => ({
      protocolContractAddresses: { feeJuice: Fr.ZERO },
      txsLimits: { gas: { daGas: 1, l2Gas: 1 } },
    }),
    getCurrentMinFees: async () => GasFees.empty(),
    getBlockData: async () => undefined,
    getBlockNumber: async () => block,
  },
}
const account = { getAddress: () => Fr.ZERO }
const fee = { getGasSettings: () => undefined }
const wait = (timeoutSeconds = 5) =>
  waitForSandboxL1ToL2Message(wallet as never, account as never, Fr.ZERO, {
    timeoutSeconds,
    feePaymentMethod: fee as never,
  })

describe("waitForSandboxL1ToL2Message", () => {
  beforeEach(() => {
    h.debug.mockReturnValue({ warpL2TimeAtLeastBy: h.warp })
    h.warp.mockResolvedValue(undefined)
  })
  afterEach(() => vi.resetAllMocks())

  it("mines nothing for a message that is already consumable", async () => {
    h.ready.mockResolvedValue(true)
    await wait()
    expect(h.warp).not.toHaveBeenCalled()
  })

  it("warps one block at a time until the message is consumable", async () => {
    h.ready.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true)
    await wait()
    expect(h.debug).toHaveBeenCalledWith(AZTEC_NODE_URL)
    expect(h.warp.mock.calls).toEqual([[1], [1]])
    expect(h.fill).not.toHaveBeenCalled()
  })

  it.each(["Method not found: nodeDebug_warpL2TimeAtLeastBy", "no automine sequencer is running"])(
    "sends a filler tx when the node answers %s",
    async (message) => {
      h.ready.mockResolvedValueOnce(false).mockResolvedValue(true)
      h.warp.mockRejectedValue(new Error(message))
      h.fill.mockImplementation(async () => void block++)
      await wait()
      expect(h.fill).toHaveBeenCalledOnce()
    },
  )

  it("tries again when a warp loses the slot to a concurrent block", async () => {
    h.ready.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true)
    h.warp.mockRejectedValueOnce(
      new Error(
        "Checkpoint or block for slot 34 is expired: L1 synced to 2 which is past the next slot start 1.",
      ),
    )
    await wait()
    expect(h.warp).toHaveBeenCalledTimes(2)
    expect(h.fill).not.toHaveBeenCalled()
  })

  it("fails on any other warp error", async () => {
    h.ready.mockResolvedValue(false)
    h.warp.mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:8080"))
    await expect(wait()).rejects.toThrow(/ECONNREFUSED/)
    expect(h.fill).not.toHaveBeenCalled()
  })

  it("fails when the message is not consumable in time", async () => {
    h.ready.mockResolvedValue(false)
    await expect(wait(1)).rejects.toThrow(/Timeout awaiting L1→L2 message/)
  })
})
