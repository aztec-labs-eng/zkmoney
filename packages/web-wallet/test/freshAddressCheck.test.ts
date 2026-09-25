/**
 * The fresh-address verdict on the paste sheet: what the L1 reads and this wallet's own records say
 * about a destination, which of them wins when several apply, and how the hook keeps a verdict
 * pinned to the address still in the field. Nothing here blocks; the screener does that.
 */
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress, type Address } from "viem"
import type { Contact, WithdrawalRecord } from "@obsidion/front-core"

const h = vi.hoisted(() => ({
  l1ChainId: 11155111,
  client: {
    getTransactionCount: vi.fn(),
    getBalance: vi.fn(),
    getCode: vi.fn(),
  },
  load: vi.fn(),
  list: vi.fn(),
  getEntries: vi.fn(),
}))

vi.mock("../src/config/env", () => ({ getConfig: () => ({ l1ChainId: h.l1ChainId }) }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: () => h.client }))
vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => false }))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({
  getWithdrawalStore: () => ({ load: h.load, list: h.list }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  ContactStorage: { get: () => ({ getEntries: h.getEntries }) },
}))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: () => null,
  Icon: () => null,
}))

const {
  addressExplorerUrl,
  checkFreshAddress,
  FRESH_ADDRESS_VERDICT_COPY,
  useFreshAddressVerdict,
} = await import("../src/features/withdraw/freshAddressCheck")
type FreshAddressCheckDeps = Parameters<typeof checkFreshAddress>[1]
type FreshAddressVerdict = Awaited<ReturnType<typeof checkFreshAddress>>

const TARGET = getAddress(`0x${"dd".repeat(20)}`)
const OTHER = getAddress(`0x${"ee".repeat(20)}`)

function fakeClient(rpc: { nonce?: number; balance?: bigint; code?: string } = {}) {
  return {
    getTransactionCount: vi.fn().mockResolvedValue(rpc.nonce ?? 0),
    getBalance: vi.fn().mockResolvedValue(rpc.balance ?? 0n),
    getCode: vi.fn().mockResolvedValue(rpc.code ?? "0x"),
  }
}

const rpcDown = () => vi.fn().mockRejectedValue(new Error("rpc down"))

function record(
  recipient: string,
  extra: Partial<Pick<WithdrawalRecord, "intent" | "phase">> = {},
): WithdrawalRecord {
  return {
    localId: `wdraw_${recipient.slice(2, 8)}`,
    recipient: recipient as Address,
    phase: "done",
    recipientProvenance: "saved-recipient",
    ...extra,
  } as WithdrawalRecord
}

function contact(
  address: string,
  provenance: "deposit-attested" | "saved-recipient",
  extra: { deletedAt?: number; lastUsedAt?: number; addressKind?: Contact["addressKind"] } = {},
): Contact {
  return {
    name: "wallet",
    address,
    addressKind: extra.addressKind ?? "ethereum-l1",
    l1Wallet: {
      provider: "manual",
      provenance,
      deletedAt: extra.deletedAt,
      lastUsedAt: extra.lastUsedAt,
    },
  }
}

function deps(over: Partial<FreshAddressCheckDeps> = {}): FreshAddressCheckDeps {
  return {
    client: fakeClient(),
    withdrawals: async () => [],
    contacts: async () => [],
    ...over,
  }
}

const check = (over: Partial<FreshAddressCheckDeps> = {}) => checkFreshAddress(TARGET, deps(over))

describe("checkFreshAddress verdicts", () => {
  it("is fresh with nothing on L1 and nothing local", async () => {
    expect(await check()).toEqual({ kind: "fresh" })
  })

  it("reads a nonce as history", async () => {
    expect(await check({ client: fakeClient({ nonce: 1 }) })).toEqual({ kind: "history" })
  })

  it("reads a balance as history", async () => {
    expect(await check({ client: fakeClient({ balance: 1n }) })).toEqual({ kind: "history" })
  })

  it("reads code as a contract", async () => {
    expect(await check({ client: fakeClient({ code: "0x60006000" }) })).toEqual({
      kind: "contract",
    })
  })

  it("reads a withdrawal record naming the address as withdrew-before", async () => {
    expect(await check({ withdrawals: async () => [record(TARGET)] })).toEqual({
      kind: "withdrew-before",
    })
  })

  it("reads a saved-recipient L1 contact as withdrew-before", async () => {
    expect(await check({ contacts: async () => [contact(TARGET, "saved-recipient")] })).toEqual({
      kind: "withdrew-before",
    })
  })

  it("reads a deposit-attested L1 contact as linked-deposit", async () => {
    expect(await check({ contacts: async () => [contact(TARGET, "deposit-attested")] })).toEqual({
      kind: "linked-deposit",
    })
  })

  it("asks the client about the pasted address", async () => {
    const client = fakeClient()
    await check({ client })
    expect(client.getTransactionCount).toHaveBeenCalledWith({ address: TARGET })
    expect(client.getBalance).toHaveBeenCalledWith({ address: TARGET })
    expect(client.getCode).toHaveBeenCalledWith({ address: TARGET })
  })
})

describe("checkFreshAddress precedence", () => {
  const everything = () => ({
    client: fakeClient({ nonce: 3, balance: 5n, code: "0x6000" }),
    withdrawals: async () => [record(TARGET)],
    contacts: async () => [contact(TARGET, "deposit-attested"), contact(TARGET, "saved-recipient")],
  })

  it("contract outranks everything", async () => {
    expect(await check(everything())).toEqual({ kind: "contract" })
  })

  it("linked-deposit outranks withdrew-before and history", async () => {
    const all = everything()
    expect(await check({ ...all, client: fakeClient({ nonce: 3, balance: 5n }) })).toEqual({
      kind: "linked-deposit",
    })
  })

  it("withdrew-before outranks history", async () => {
    expect(
      await check({
        client: fakeClient({ nonce: 3, balance: 5n }),
        withdrawals: async () => [record(TARGET)],
        contacts: async () => [contact(TARGET, "saved-recipient")],
      }),
    ).toEqual({ kind: "withdrew-before" })
  })

  it("history outranks fresh", async () => {
    expect(await check({ client: fakeClient({ nonce: 3 }) })).toEqual({ kind: "history" })
  })
})

describe("checkFreshAddress when a read fails", () => {
  it("is unknown when the RPC is down and nothing local applies", async () => {
    const client = { getTransactionCount: rpcDown(), getBalance: rpcDown(), getCode: rpcDown() }
    expect(await check({ client })).toEqual({ kind: "unknown" })
  })

  it("keeps the local verdict when the RPC is down", async () => {
    const client = { getTransactionCount: rpcDown(), getBalance: rpcDown(), getCode: rpcDown() }
    expect(await check({ client, withdrawals: async () => [record(TARGET)] })).toEqual({
      kind: "withdrew-before",
    })
    expect(
      await check({ client, contacts: async () => [contact(TARGET, "deposit-attested")] }),
    ).toEqual({ kind: "linked-deposit" })
  })

  it("still reports history from the reads that answered", async () => {
    const client = { ...fakeClient({ nonce: 2 }), getCode: rpcDown() }
    expect(await check({ client })).toEqual({ kind: "history" })
  })

  it("never calls an address fresh on a partial answer", async () => {
    const client = { ...fakeClient(), getBalance: rpcDown() }
    expect(await check({ client })).toEqual({ kind: "unknown" })
  })

  it("falls back to the L1 verdict when a local store will not load", async () => {
    expect(
      await check({
        withdrawals: async () => {
          throw new Error("store locked")
        },
        contacts: async () => {
          throw new Error("store locked")
        },
      }),
    ).toEqual({ kind: "fresh" })
  })
})

describe("checkFreshAddress local filters", () => {
  it("ignores a tombstoned contact", async () => {
    const contacts = async () => [contact(TARGET, "deposit-attested", { deletedAt: 10 })]
    expect(await check({ contacts })).toEqual({ kind: "fresh" })
  })

  it("counts a contact revived after its removal", async () => {
    const contacts = async () => [
      contact(TARGET, "deposit-attested", { deletedAt: 10, lastUsedAt: 20 }),
    ]
    expect(await check({ contacts })).toEqual({ kind: "linked-deposit" })
  })

  it("ignores a contact removed after its last use", async () => {
    const contacts = async () => [
      contact(TARGET, "saved-recipient", { deletedAt: 30, lastUsedAt: 20 }),
    ]
    expect(await check({ contacts })).toEqual({ kind: "fresh" })
  })

  it("ignores a non-L1 contact carrying the same address string", async () => {
    const contacts = async () => [contact(TARGET, "saved-recipient", { addressKind: "aztec-l2" })]
    expect(await check({ contacts })).toEqual({ kind: "fresh" })
  })

  it("ignores failed records", async () => {
    const withdrawals = async () => [record(TARGET, { phase: "failed" })]
    expect(await check({ withdrawals })).toEqual({ kind: "fresh" })
  })

  it("ignores registration and migration burns", async () => {
    const withdrawals = async () => [
      record(TARGET, { intent: "registration" }),
      record(TARGET, { intent: "migration" }),
    ]
    expect(await check({ withdrawals })).toEqual({ kind: "fresh" })
  })

  it("counts an in-flight record, not only a finished one", async () => {
    const withdrawals = async () => [record(TARGET, { phase: "submitting" })]
    expect(await check({ withdrawals })).toEqual({ kind: "withdrew-before" })
  })

  it("ignores records and contacts for another address", async () => {
    expect(
      await check({
        withdrawals: async () => [record(OTHER)],
        contacts: async () => [contact(OTHER, "deposit-attested")],
      }),
    ).toEqual({ kind: "fresh" })
  })

  it("matches addresses case-insensitively", async () => {
    const lower = TARGET.toLowerCase()
    expect(await check({ withdrawals: async () => [record(lower)] })).toEqual({
      kind: "withdrew-before",
    })
    expect(await check({ contacts: async () => [contact(lower, "deposit-attested")] })).toEqual({
      kind: "linked-deposit",
    })
    expect(
      await checkFreshAddress(
        lower as Address,
        deps({ withdrawals: async () => [record(TARGET)] }),
      ),
    ).toEqual({ kind: "withdrew-before" })
  })
})

describe("FRESH_ADDRESS_VERDICT_COPY", () => {
  it("names every verdict the sheet renders, with its tone", () => {
    expect(Object.keys(FRESH_ADDRESS_VERDICT_COPY).sort()).toEqual(
      ["contract", "fresh", "history", "linked-deposit", "unknown", "withdrew-before"].sort(),
    )
    expect(FRESH_ADDRESS_VERDICT_COPY.fresh.tone).toBe("success")
    expect(FRESH_ADDRESS_VERDICT_COPY.contract.tone).toBe("error")
    expect(FRESH_ADDRESS_VERDICT_COPY["linked-deposit"].tone).toBe("error")
    expect(FRESH_ADDRESS_VERDICT_COPY.history.tone).toBe("warning")
    expect(FRESH_ADDRESS_VERDICT_COPY["withdrew-before"].tone).toBe("warning")
    expect(FRESH_ADDRESS_VERDICT_COPY.unknown.tone).toBe("warning")
  })

  it("carries no em dashes", () => {
    for (const { title, body } of Object.values(FRESH_ADDRESS_VERDICT_COPY)) {
      expect(`${title} ${body}`).not.toMatch(/—/)
    }
  })
})

describe("addressExplorerUrl", () => {
  it("links Etherscan on a public L1", () => {
    h.l1ChainId = 11155111
    expect(addressExplorerUrl(TARGET)).toBe(`https://sepolia.etherscan.io/address/${TARGET}`)
  })

  it("is undefined on a chain with no explorer", () => {
    h.l1ChainId = 31337
    expect(addressExplorerUrl(TARGET)).toBeUndefined()
    h.l1ChainId = 11155111
  })
})

describe("useFreshAddressVerdict", () => {
  let container: HTMLDivElement
  let root: Root
  let seen: FreshAddressVerdict | undefined

  const Probe = ({ address, enabled }: { address: string; enabled?: boolean }) => {
    seen = useFreshAddressVerdict(address, enabled)
    return null
  }

  const render = (address: string, enabled?: boolean) =>
    act(async () => {
      root.render(createElement(Probe, { address, enabled }))
    })
  const elapse = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    seen = undefined
    for (const fn of [h.client.getTransactionCount, h.client.getBalance, h.client.getCode]) {
      fn.mockReset()
    }
    h.client.getTransactionCount.mockResolvedValue(0)
    h.client.getBalance.mockResolvedValue(0n)
    h.client.getCode.mockResolvedValue("0x")
    h.load.mockReset().mockResolvedValue(undefined)
    h.list.mockReset().mockReturnValue([])
    h.getEntries.mockReset().mockResolvedValue([])
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  it("is idle until the field holds an address", async () => {
    await render("0x1234")
    expect(seen).toEqual({ kind: "idle" })
    await elapse(1000)
    expect(h.client.getCode).not.toHaveBeenCalled()
  })

  it("is idle while disabled", async () => {
    await render(TARGET, false)
    await elapse(1000)
    expect(seen).toEqual({ kind: "idle" })
    expect(h.client.getCode).not.toHaveBeenCalled()
  })

  it("checks after the debounce and reads the store and the contacts", async () => {
    await render(TARGET)
    expect(seen).toEqual({ kind: "checking" })
    await elapse(299)
    expect(h.client.getCode).not.toHaveBeenCalled()
    await elapse(1)
    expect(seen).toEqual({ kind: "fresh" })
    expect(h.load).toHaveBeenCalled()
    expect(h.list).toHaveBeenCalled()
    expect(h.getEntries).toHaveBeenCalled()
  })

  it("reads the wallet's own records through the store", async () => {
    h.list.mockReturnValue([record(TARGET)])
    await render(TARGET)
    await elapse(300)
    expect(seen).toEqual({ kind: "withdrew-before" })
  })

  it("drops a result for an address no longer in the field", async () => {
    let releaseFirst!: (code: string) => void
    h.client.getCode.mockImplementation(({ address }: { address: string }) =>
      address === TARGET
        ? new Promise<string>((resolve) => {
            releaseFirst = resolve
          })
        : Promise.resolve("0x"),
    )
    h.client.getTransactionCount.mockImplementation(async ({ address }: { address: string }) =>
      address === OTHER ? 4 : 0,
    )
    await render(TARGET)
    await elapse(300)
    expect(seen).toEqual({ kind: "checking" })
    await render(OTHER)
    expect(seen).toEqual({ kind: "checking" })
    await elapse(300)
    expect(seen).toEqual({ kind: "history" })
    await act(async () => {
      releaseFirst("0x6000")
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(seen).toEqual({ kind: "history" })
  })

  it("treats a case change of the same address as no change", async () => {
    await render(TARGET.toLowerCase())
    await elapse(300)
    expect(seen).toEqual({ kind: "fresh" })
    await render(TARGET)
    expect(seen).toEqual({ kind: "fresh" })
    await elapse(300)
    expect(h.client.getCode).toHaveBeenCalledTimes(1)
  })

  it("returns to idle when the address is cleared", async () => {
    await render(TARGET)
    await elapse(300)
    expect(seen).toEqual({ kind: "fresh" })
    await render("")
    expect(seen).toEqual({ kind: "idle" })
  })

  it("reports unknown when the RPC is down", async () => {
    h.client.getTransactionCount.mockRejectedValue(new Error("rpc down"))
    h.client.getBalance.mockRejectedValue(new Error("rpc down"))
    h.client.getCode.mockRejectedValue(new Error("rpc down"))
    await render(TARGET)
    await elapse(300)
    expect(seen).toEqual({ kind: "unknown" })
  })
})
