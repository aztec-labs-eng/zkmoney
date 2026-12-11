import { beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  memoryBackend,
  memoryStore,
  openDatabase,
  TICKET_SPENT_KEY,
  type AccountServiceClient,
  type MemoryBackend,
  type TicketDevice,
  deriveBootstrapKey,
  WalletError,
} from "@obsidion/front-core"
import { ticketKnownSpent } from "@obsidion/wallet-features/flows/paylink/ticketSpent"

const h = vi.hoisted(() => ({
  prepare: vi.fn(),
  settled: vi.fn(),
  unspent: vi.fn(),
  redeem: vi.fn(),
  prove: vi.fn(async (_inputs: Record<string, unknown>) => ({
    proof: new Uint8Array([1, 2]),
    publicInputs: [] as string[],
  })),
  warm: vi.fn(async () => {}),
  /** What the link's fragment decodes to. */
  params: { paylinkType: "ticket", secret: "secret" },
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  prepareGoldenTicketWitness: h.prepare,
  assertGoldenTicketNoteSettled: h.settled,
  assertGoldenTicketLinkUnspent: h.unspent,
  decodePaylinkInline: () => h.params,
}))

const ticket = await import("@obsidion/wallet-features/flows/onboarding/goldenTicket")
const { PREPARED_ROOT_MAX_AGE_BLOCKS, prewarmGoldenTicket, redeemGoldenTicketForLink } = ticket
const prepared = ticket.createPreparedTicket({ prove: h.prove, warm: h.warm })

const DAI = 10n ** 18n
const refused = (status: number, error: string) =>
  new WalletError("accountService.refused", error, { data: { status: String(status), error } })
/** The passkey's master secret, and the bootstrap owner it derives. */
const secretKey = new Fr(7n)
const owner = deriveBootstrapKey(secretKey).address.toLowerCase()
const offer = {
  goldenTicket: { threshold: (2n * DAI).toString(), schedule: { fee: "1", minDeposit: "0" } },
}
const service = (info: object) =>
  ({
    domainInfo: async () => info,
    redeemGoldenTicket: h.redeem,
  } as unknown as AccountServiceClient)

/** A wallet whose node is at `head`; each test gets its own, so nothing prepared leaks between them. */
const walletAt = (head: { block: number }) =>
  ({ node: { getBlockNumber: async () => head.block } } as never)

const preparedAt = (blockNumber: number) => ({
  amount: 3n * DAI,
  inputs: { note: "n" },
  root: new Fr(1n),
  blockNumber,
  token: { toField: () => new Fr(9n) },
  classIds: [new Fr(3n), new Fr(4n)],
  uniqueNoteHash: new Fr(5n),
  nullifier: new Fr(2n),
})

/** The device's saved keys, where a ticket refused as spent is remembered. */
let backend: MemoryBackend
let device: TicketDevice
const knownSpent = () =>
  ticketKnownSpent({ ticketSpent: backend.entries.get(TICKET_SPENT_KEY) ?? null }, "frag")

const redeem = (wallet = walletAt({ block: 5 }), info: object = offer, onProving?: () => void) =>
  redeemGoldenTicketForLink({
    wallet,
    contractService: {} as never,
    accountService: service(info),
    secretKey,
    fragment: "frag",
    device,
    prepared,
    onProving,
  })

describe("redeemGoldenTicketForLink", () => {
  beforeEach(() => {
    backend = memoryBackend()
    device = {
      database: openDatabase(backend),
      device: memoryStore({ loaded: true, ticketSignups: new Map(), ticketSpent: null }),
    }
    h.prepare.mockReset()
    h.settled.mockReset()
    h.unspent.mockReset()
    h.redeem.mockReset()
    h.prove.mockClear()
    h.prepare.mockImplementation(async () => preparedAt(5))
    h.settled.mockResolvedValue(undefined)
    h.unspent.mockResolvedValue(undefined)
  })

  it("reads no offer as unavailable before any proof", async () => {
    await expect(redeem(undefined, { goldenTicket: null })).resolves.toEqual({
      status: "unavailable",
    })
    expect(h.prove).not.toHaveBeenCalled()
  })

  it("reads a redeem the service paused meanwhile as unavailable, keeping the amount", async () => {
    h.redeem.mockRejectedValueOnce(refused(503, "ticket_paused"))
    await expect(redeem()).resolves.toEqual({ status: "unavailable", amount: 3n * DAI })
  })

  it("surfaces every other refusal and returns the service's status otherwise", async () => {
    h.redeem.mockRejectedValueOnce(refused(400, "ticket_invalid"))
    await expect(redeem()).rejects.toThrow("ticket_invalid")
    h.redeem.mockRejectedValueOnce(refused(503, "golden ticket store unavailable"))
    await expect(redeem()).rejects.toThrow("store unavailable")
    h.redeem.mockResolvedValueOnce({ status: "created" })
    await expect(redeem()).resolves.toEqual({ status: "created", amount: 3n * DAI })
    expect(knownSpent()).toBe(false)
  })

  it("names the circuit assert a failed proof stopped on, and passes any other failure on", async () => {
    for (const [text, assert] of [
      ["Circuit execution failed: paylink token mismatch", "paylink token mismatch"],
      ["Assertion failed: 'note.amount >= threshold'", "unnamed"],
    ]) {
      h.prove.mockRejectedValueOnce(new Error(text))
      await expect(redeem()).rejects.toMatchObject({
        code: "registration.ticketUnproven",
        data: { assert },
      })
    }
    const crashed = new Error("the proving worker crashed")
    h.prove.mockRejectedValueOnce(crashed)
    await expect(redeem()).rejects.toBe(crashed)
  })

  it("remembers a ticket the service refused as spent, and still surfaces the refusal", async () => {
    h.redeem.mockRejectedValueOnce(refused(409, "ticket_spent"))
    await expect(redeem()).rejects.toThrow("ticket_spent")
    await vi.waitFor(() => expect(knownSpent()).toBe(true))
  })

  it("binds the passkey's owner and the live threshold to the prepared witness, and says when it proves", async () => {
    h.redeem.mockResolvedValueOnce({ status: "created" })
    const onProving = vi.fn()
    await redeem(walletAt({ block: 5 }), offer, onProving)
    expect(onProving).toHaveBeenCalledTimes(1)
    expect(h.prove.mock.calls[0]![0]).toMatchObject({
      note: "n",
      owner: new Fr(BigInt(owner)).toString(),
      threshold: `0x${(2n * DAI).toString(16)}`,
    })
    expect(h.redeem).toHaveBeenCalledWith(
      expect.objectContaining({
        blockNumber: 5,
        owner,
        classIds: [new Fr(3n).toString(), new Fr(4n).toString()],
      }),
    )
  })

  it("never proves a note below the live threshold", async () => {
    h.prepare.mockImplementation(async () => ({ ...preparedAt(5), amount: DAI }))
    const onProving = vi.fn()
    await expect(redeem(walletAt({ block: 5 }), offer, onProving)).resolves.toEqual({
      status: "below_threshold",
      amount: DAI,
    })
    expect(onProving).not.toHaveBeenCalled()
    expect(h.prove).not.toHaveBeenCalled()
  })

  describe("prepared before the passkey", () => {
    it("reads the witness again once its root has aged past the bound", async () => {
      const head = { block: 5 }
      const wallet = walletAt(head)
      prewarmGoldenTicket(prepared, { wallet, contractService: {} as never }, "frag")
      head.block = 5 + PREPARED_ROOT_MAX_AGE_BLOCKS + 1
      h.prepare.mockImplementation(async () => preparedAt(head.block))
      h.redeem.mockResolvedValueOnce({ status: "created" })
      await redeem(wallet)
      expect(h.prepare).toHaveBeenCalledTimes(2)
      expect(h.redeem).toHaveBeenCalledWith(expect.objectContaining({ blockNumber: head.block }))
    })

    it("reads the witness again when the head is below its root", async () => {
      const head = { block: 5 }
      const wallet = walletAt(head)
      h.prepare.mockImplementationOnce(async () => preparedAt(9))
      prewarmGoldenTicket(prepared, { wallet, contractService: {} as never }, "frag")
      h.redeem.mockResolvedValueOnce({ status: "created" })
      await redeem(wallet)
      expect(h.prepare).toHaveBeenCalledTimes(2)
      expect(h.redeem).toHaveBeenCalledWith(expect.objectContaining({ blockNumber: 5 }))
    })

    it("reads the witness again on the retry after the service refused its root", async () => {
      const head = { block: 5 }
      const wallet = walletAt(head)
      prewarmGoldenTicket(prepared, { wallet, contractService: {} as never }, "frag")
      h.redeem.mockRejectedValueOnce(refused(400, "ticket_root_mismatch"))
      await expect(redeem(wallet)).rejects.toThrow("ticket_root_mismatch")
      expect(h.prepare).toHaveBeenCalledTimes(1)

      head.block = 6
      h.prepare.mockImplementation(async () => preparedAt(6))
      h.redeem.mockResolvedValueOnce({ status: "created" })
      await expect(redeem(wallet)).resolves.toEqual({ status: "created", amount: 3n * DAI })
      expect(h.prepare).toHaveBeenCalledTimes(2)
      expect(h.redeem).toHaveBeenLastCalledWith(expect.objectContaining({ blockNumber: 6 }))
    })

    it("spends no ticket on a prepared note the link spent since, and reads it again on the retry", async () => {
      const wallet = walletAt({ block: 5 })
      prewarmGoldenTicket(prepared, { wallet, contractService: {} as never }, "frag")
      const spent = new WalletError("registration.ticketLinkSpent", "escrow spent in block 6")
      h.settled.mockRejectedValueOnce(spent)
      await expect(redeem(wallet)).rejects.toBe(spent)
      expect(h.settled).toHaveBeenCalledWith(
        expect.objectContaining({ wallet }),
        h.params,
        expect.objectContaining({ uniqueNoteHash: new Fr(5n) }),
      )
      expect(h.redeem).not.toHaveBeenCalled()

      // The retry reads the note afresh, which finds the link spent.
      h.prepare.mockRejectedValue(spent)
      await expect(redeem(wallet)).rejects.toBe(spent)
      expect(h.settled).toHaveBeenCalledOnce()
      expect(h.redeem).not.toHaveBeenCalled()
    })

    it("spends no ticket on a link spent while its proof ran", async () => {
      let proved = false
      h.prove.mockImplementationOnce(async () => {
        proved = true
        return { proof: new Uint8Array([1, 2]), publicInputs: [] }
      })
      h.unspent.mockImplementation(async () => {
        if (proved) throw new WalletError("registration.ticketLinkSpent", "escrow spent in block 6")
      })
      await expect(redeem()).rejects.toMatchObject({ code: "registration.ticketLinkSpent" })
      expect(h.redeem).not.toHaveBeenCalled()
    })

    it("checks no note it read just now", async () => {
      h.redeem.mockResolvedValueOnce({ status: "created" })
      await expect(redeem()).resolves.toEqual({ status: "created", amount: 3n * DAI })
      expect(h.settled).not.toHaveBeenCalled()
    })

    it("reads the witness again when the early read failed", async () => {
      const wallet = walletAt({ block: 5 })
      h.prepare.mockRejectedValueOnce(new Error("note not synced"))
      prewarmGoldenTicket(prepared, { wallet, contractService: {} as never }, "frag")
      h.redeem.mockResolvedValueOnce({ status: "created" })
      await expect(redeem(wallet)).resolves.toEqual({ status: "created", amount: 3n * DAI })
      expect(h.prepare).toHaveBeenCalledTimes(2)
    })
  })
})
