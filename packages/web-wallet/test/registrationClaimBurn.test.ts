/**
 * The withdrawal record a registration-funding claim keeps for its exit: the whole escrow to the
 * SIPA on the link's voucher, seeded before the batch signs, mined after it, failed or dropped when
 * the batch does not go out, and armed on the chain watcher. An ordinary claim keeps none and
 * claims on L2 as before. An email link proves against the SIPA, never the account.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PendingRegistrationStore, WithdrawalStorage } from "@obsidion/front-core"
import {
  DEFAULT_CONTRACTS,
  GOLDEN_TICKET_PROVER_TIP,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"
import { provingProgress, ProvingStage } from "@obsidion/proving-progress"
import { TxStatus } from "@aztec/stdlib/tx"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"
import { saveRegistrationTerms } from "../src/features/onboarding/registrationTerms"

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const CUT = dai(0.1)
/** Below the field modulus, as a real L2 tx hash is. */
const HASH = `0x${"11".repeat(32)}`
const L2_TOKEN = `0x${"00".repeat(31)}aa`
const sipaAddress = `0x${"cc".repeat(20)}` as const
const h = vi.hoisted(() => ({
  fundingCut: vi.fn(async () => 100_000_000_000_000_000n),
  claimSdk: vi.fn(async (..._args: unknown[]) => "0x" + "11".repeat(32)),
  exitSdk: vi.fn(async (_args: unknown) => ({
    txHash: "0x" + "11".repeat(32),
    blockNumber: 42,
    amount: 3n * 10n ** 18n,
    l1Recipient: "0x" + "cc".repeat(20),
    processorTip: 10n ** 17n,
    proverTip: 10n ** 18n,
  })),
  getTxReceipt: vi.fn(async () => ({ status: "success", blockNumber: 42 })),
  watch: vi.fn(async (_record: unknown) => {}),
  portal: { address: `0x${"11".repeat(20)}` },
  flavor: { type: "" },
}))
vi.mock("@obsidion/sdk", async (original) => ({
  ...(await original<typeof import("@obsidion/sdk")>()),
  readFpcFundingCut: h.fundingCut,
  exitPaylinkWithVoucher: h.exitSdk,
  PaylinkService: class {
    claimSponsoredPaylink = h.claimSdk
  },
  decodePaylinkInline: () => ({
    paylinkType: h.flavor.type,
    secret: { toString: () => "secret", toBuffer: () => new Uint8Array(32) },
  }),
  paylinkVoucherUses: async () => 1,
}))
vi.mock("../src/config/env", async (original) => ({
  ...(await original<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
vi.mock("../src/config/oxideTuple", async (original) => ({
  ...(await original<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ portal: h.portal.address, l2Token: L2_TOKEN }),
  l1PublicClient: () => ({}),
}))
vi.mock("@obsidion/front-core", async (original) => ({
  ...(await original<typeof import("@obsidion/front-core")>()),
  readPaylinkNote: async () => ({
    amount: 3n * 10n ** 18n,
    tokenAddress: AztecAddress.fromStringUnsafe(L2_TOKEN),
  }),
  patchClaimRowMemo: () => {},
  TxLifecycleService: {
    getInstance: () => ({
      startTrackingTx: async () => "claim-row",
      recordPreSubmitPaylinkRow: async () => {},
      patchTxHashForQueue: async () => {},
      completeTransaction: () => {},
      failTransaction: () => {},
    }),
  },
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorRail: async () => ({ sponsor: { railId: 2, fpcAddress: {}, fpcArtifact: {} } }),
  claimSponsorContext: async () => ({ railId: 1, fpcAddress: {}, fpcArtifact: {} }),
  noteSubscribed: () => {},
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: () => {} }))
vi.mock("../src/lib/analytics", async (original) => ({
  ...(await original<typeof import("../src/lib/analytics")>()),
  paylinkPh: async () => "fixture",
  firePaylinkEvent: () => {},
}))
// The store is real; the deployment wiring and the watcher boot need a manifest this suite has not.
vi.mock("../src/features/withdraw/withdrawGateway", async (original) => ({
  ...(await original<typeof import("../src/features/withdraw/withdrawGateway")>()),
  currentDeployment: async () => undefined,
  publishedBurn: async () => undefined,
  ensureWithdrawalTracker: async () => ({ watch: h.watch }),
}))
const { claimSponsoredLink, RegistrationFundingError } = await import(
  "../src/features/paylink/sponsoredPaylink"
)
const { getWithdrawalStore } = await import("../src/features/withdraw/withdrawGateway")

const account = `0x${"aa".repeat(20)}`
const l2Address = `0x${"bb".repeat(32)}` as const
const NOTE = 3n * 10n ** 18n
const deps = {
  account: { getAddress: () => ({ toString: () => l2Address }) },
  wallet: { node: { getTxReceipt: h.getTxReceipt } },
  contractService: { registerContractWithName: async () => {} },
  teeSigner: { enclave: true },
  tokenService: {
    fetchTokenInformation: async () => ({
      symbol: "DAI",
      name: "DAI",
      decimals: 18,
      address: `0x${"aa".repeat(32)}`,
    }),
  },
} as never
const pending = PendingRegistrationStore.get(webStorage)
/** The SIPA's field: what an exit proof's caller slot must carry. */
const SIPA_FIELD = `0x${"00".repeat(12)}${"cc".repeat(20)}`
const boundProof = (caller = SIPA_FIELD) => ({
  vkey: ["0x1"],
  proof: ["0x2"],
  public_inputs: [caller, "0x02", "0x03", "0x04", "0x05", "0x06", "0x07"],
})

const terms = (overrides: Partial<Parameters<typeof saveRegistrationTerms>[0]> = {}) =>
  saveRegistrationTerms({
    account,
    tag: "alice",
    deadline: 4102444800,
    fee: String(dai(0.5)),
    minDeposit: "0",
    feeWaived: true,
    paylinkFunded: true,
    paylinkId: "id:link",
    ...overrides,
  })
const fund = (opts: Record<string, unknown> = {}) =>
  claimSponsoredLink(deps, "fixture", undefined, undefined, { fundRegistration: true, ...opts })
const withdrawals = () => getWithdrawalStore().list()
const exitArgs = () => h.exitSdk.mock.calls[0]?.[0] as Record<string, unknown>

let portals = 0
beforeEach(async () => {
  localStorage.clear()
  ;(WithdrawalStorage as unknown as { instance: unknown }).instance = null
  await pending.load()
  vi.clearAllMocks()
  h.flavor.type = DEFAULT_CONTRACTS.paylinkDirect
  h.fundingCut.mockResolvedValue(CUT)
  h.claimSdk.mockResolvedValue(HASH)
  h.exitSdk.mockResolvedValue({
    txHash: HASH,
    blockNumber: 42,
    amount: NOTE,
    l1Recipient: sipaAddress,
    processorTip: WITHDRAW_PROCESSOR_TIP,
    proverTip: GOLDEN_TICKET_PROVER_TIP,
  })
  h.getTxReceipt.mockResolvedValue({ status: "success", blockNumber: 42 })
  // A fresh portal per test: the cut reader caches one read per deployment.
  h.portal.address = `0x${String(++portals).padStart(40, "0")}`
  // The store keeps its records across tests: put the registration back where every case starts.
  await pending.upsert(
    account,
    {
      broadcast: true,
      phase: "awaiting_deposit",
      fundedAt: undefined,
      sweptAt: undefined,
      sipaAddress,
    },
    {
      tag: "alice",
      nameHash: `0x${"dd".repeat(32)}`,
      l2Address,
      l1ChainId: 31337,
      sipaAddress,
      depositToken: `0x${"ee".repeat(20)}`,
      broadcast: true,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
    },
  )
  terms()
})

describe("a registration-funding claim's exit record", () => {
  it("is seeded before the batch signs and marked mined after it, armed on the watcher", async () => {
    let seeded: ReturnType<typeof withdrawals> = []
    h.exitSdk.mockImplementation(async () => {
      seeded = withdrawals()
      return {
        txHash: HASH,
        blockNumber: 42,
        amount: NOTE,
        l1Recipient: sipaAddress,
        processorTip: WITHDRAW_PROCESSOR_TIP,
        proverTip: GOLDEN_TICKET_PROVER_TIP,
      }
    })
    expect(await fund()).toBe(HASH)
    expect(seeded).toHaveLength(1)
    expect(seeded[0]).toMatchObject({
      phase: "submitting",
      operationId: exitArgs().operationId,
      recipient: "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC",
      source: "paylink",
      intent: "registration",
      // What the SIPA receives: 3 less the tips and the withdrawal cut.
      amount: "1.8",
      rawAmount: NOTE.toString(),
      processorTip: WITHDRAW_PROCESSOR_TIP.toString(),
      proverTip: GOLDEN_TICKET_PROVER_TIP.toString(),
      fpcFundingCut: CUT.toString(),
      tokenSymbol: "DAI",
    })
    expect(seeded[0]?.l2TxHash).toBeUndefined()

    const [mined] = withdrawals()
    expect(mined).toMatchObject({ phase: "l2_mined", l2TxHash: HASH, blockNumber: 42 })
    expect(h.watch).toHaveBeenCalledWith(expect.objectContaining({ l2TxHash: HASH }))
    expect(withdrawals()).toHaveLength(1)
    // Nothing is claimed on L2.
    expect(h.claimSdk).not.toHaveBeenCalled()
  })

  it("exits the whole escrow to the SIPA on the voucher rail, both tips and the broadcast named", async () => {
    expect(await fund()).toBe(HASH)
    const args = exitArgs()
    expect(String(args.l1Recipient).toLowerCase()).toBe(sipaAddress)
    expect(args.processorTip).toBe(WITHDRAW_PROCESSOR_TIP)
    // The exit helper defaults the prover tip to zero; the registration names its own.
    expect(args.proverTip).toBe(GOLDEN_TICKET_PROVER_TIP)
    expect(args.expectedAmount).toBe(NOTE)
    expect(args.signer).toEqual({ enclave: true })
    expect((args.sponsor as { railId: number }).railId).toBe(2)
    expect((args.withdrawal as { tuple: { l2Token: string } }).tuple.l2Token).toBe(L2_TOKEN)
    expect(args.zkProof).toBeUndefined()
    expect(String(args.tokenAddress)).toBe(L2_TOKEN)
  })

  it("tells the activation surfaces the funding is on its way, with the link's stash gone", async () => {
    const { ticketActivation } = await import("../src/features/paylink/ticketContinuation")
    const { loadRegistrationTerms } = await import("../src/features/onboarding/registrationTerms")
    expect(await fund()).toBe(HASH)
    // Home clears the stash as the claim settles; the record, not the stash, says the exit is out.
    sessionStorage.clear()
    const record = pending.current(l2Address)!
    const terms = loadRegistrationTerms(account, "alice")
    expect(ticketActivation(record, terms, withdrawals())).toEqual({ state: "submitted" })
    expect(ticketActivation(record, terms, [])).toEqual({ state: "missing_link" })
  })

  it("is nothing for an ordinary claim, which claims on L2", async () => {
    expect(await claimSponsoredLink(deps, "fixture")).toBe(HASH)
    expect(withdrawals()).toHaveLength(0)
    expect(h.exitSdk).not.toHaveBeenCalled()
    expect(h.claimSdk).toHaveBeenCalledOnce()
    const options = h.claimSdk.mock.calls[0]?.[2] as { voucher?: Record<string, unknown> }
    expect(options.voucher?.withdraw).toBeUndefined()
    expect(h.watch).not.toHaveBeenCalled()
  })

  it("is refused, with nothing seeded, while the terms lapsed or the address is unpublished", async () => {
    terms({ deadline: Math.floor(Date.now() / 1000) - 60 })
    await expect(fund()).rejects.toMatchObject({ reason: "expired" })
    terms()
    await pending.upsert(account, { broadcast: false })
    await expect(fund()).rejects.toBeInstanceOf(RegistrationFundingError)
    expect(withdrawals()).toHaveLength(0)
    expect(h.exitSdk).not.toHaveBeenCalled()
  })

  it("fails the record with the send's error, and drops it on a cancel", async () => {
    h.exitSdk.mockRejectedValueOnce(new Error("Simulation failed"))
    await expect(fund()).rejects.toThrow("Simulation failed")
    expect(withdrawals()).toHaveLength(1)
    expect(withdrawals()[0]).toMatchObject({ phase: "failed", error: "Simulation failed" })
    expect(h.watch).not.toHaveBeenCalled()

    h.exitSdk.mockRejectedValueOnce(new Error("Cancelled"))
    await expect(fund()).rejects.toThrow("Cancelled")
    expect(withdrawals()).toHaveLength(1)
  })

  it("keeps a broadcast exit at its hash when the receipt wait fails, and reports the claim by it", async () => {
    h.exitSdk.mockImplementation(async (args) => {
      const { operationId } = args as { operationId: string }
      provingProgress.emitStageStart(ProvingStage.Mining, operationId, HASH)
      throw new Error("Receipt timed out")
    })
    h.getTxReceipt.mockRejectedValue(new Error("node away"))
    expect(await fund()).toBe(HASH)
    expect(withdrawals()[0]).toMatchObject({ phase: "submitting", l2TxHash: HASH })
    expect(withdrawals()[0]?.error).toBeUndefined()
    expect(h.watch).toHaveBeenCalled()
  })

  it("fails the record when the node reports the broadcast dropped", async () => {
    h.exitSdk.mockImplementation(async (args) => {
      const { operationId } = args as { operationId: string }
      provingProgress.emitStageStart(ProvingStage.Mining, operationId, HASH)
      throw new Error("Node rejected the batch")
    })
    h.getTxReceipt.mockResolvedValue({ status: TxStatus.DROPPED } as never)
    await expect(fund()).rejects.toThrow("Node rejected the batch")
    expect(withdrawals()[0]).toMatchObject({ phase: "failed", error: "Node rejected the batch" })
  })

  describe("an email link", () => {
    beforeEach(() => {
      h.flavor.type = DEFAULT_CONTRACTS.paylinkEmail
    })

    it("proves against the SIPA the flow resolved, and passes that proof to the exit", async () => {
      const obtain = vi.fn(async (_destination: string) => boundProof())
      expect(await fund({ registrationExitProof: obtain })).toBe(HASH)
      expect(obtain).toHaveBeenCalledWith("0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC")
      expect(exitArgs().zkProof).toEqual(boundProof())
    })

    it("refuses a proof bound elsewhere before anything is seeded", async () => {
      const obtain = vi.fn(async () => boundProof(`0x${"00".repeat(12)}${"dd".repeat(20)}`))
      await expect(fund({ registrationExitProof: obtain })).rejects.toMatchObject({
        reason: "proof",
      })
      expect(withdrawals()).toHaveLength(0)
      expect(h.exitSdk).not.toHaveBeenCalled()
    })

    it("refuses a reservation that lapses while the proof is pending, with nothing seeded", async () => {
      const deadline = Math.floor(Date.now() / 1000) + 60
      terms({ deadline })
      const clock = vi.spyOn(Date, "now")
      try {
        await expect(
          fund({
            registrationExitProof: async () => {
              clock.mockReturnValue((deadline + 1) * 1000)
              return boundProof()
            },
          }),
        ).rejects.toMatchObject({ reason: "expired" })
      } finally {
        clock.mockRestore()
      }
      expect(h.exitSdk).not.toHaveBeenCalled()
      expect(withdrawals()).toHaveLength(0)
    })

    it("refuses a registration funded or confirmed while the proof is pending", async () => {
      await expect(
        fund({
          registrationExitProof: async () => {
            await pending.upsert(account, { phase: "funded", fundedAt: Date.now() })
            return boundProof()
          },
        }),
      ).rejects.toMatchObject({ reason: "no_registration" })
      await pending.upsert(account, { phase: "awaiting_deposit", fundedAt: undefined })
      await expect(
        fund({
          registrationExitProof: async () => {
            await pending.upsert(account, { phase: "confirmed" })
            return boundProof()
          },
        }),
      ).rejects.toMatchObject({ reason: "no_registration" })
      expect(h.exitSdk).not.toHaveBeenCalled()
      expect(withdrawals()).toHaveLength(0)
    })

    it("never sends a proof to a destination that moved while it was pending", async () => {
      const moved = `0x${"dd".repeat(20)}` as const
      const obtain = vi.fn(async () => {
        await pending.upsert(account, { sipaAddress: moved })
        return boundProof()
      })
      await expect(fund({ registrationExitProof: obtain })).rejects.toMatchObject({
        reason: "changed",
      })
      // The proof was asked for the approved destination, and nothing went to the new one.
      expect(obtain).toHaveBeenCalledWith("0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC")
      expect(h.exitSdk).not.toHaveBeenCalled()
      expect(withdrawals()).toHaveLength(0)
    })

    it("refuses terms re-signed to another price while the proof is pending", async () => {
      await expect(
        fund({
          registrationExitProof: async () => {
            terms({ fee: String(dai(0.7)) })
            return boundProof()
          },
        }),
      ).rejects.toMatchObject({ reason: "changed" })
      expect(h.exitSdk).not.toHaveBeenCalled()
      expect(withdrawals()).toHaveLength(0)
    })

    it("refuses when another attempt's exit to the SIPA went out while the proof was pending", async () => {
      await expect(
        fund({
          registrationExitProof: async () => {
            await getWithdrawalStore().create({
              localId: "wdraw_other_tab",
              recipient: "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC",
              recipientProvenance: "saved-recipient",
              source: "paylink",
              intent: "registration",
              amount: "1.8",
              tokenSymbol: "DAI",
              phase: "l2_mined",
              startTime: Date.now(),
            })
            return boundProof()
          },
        }),
      ).rejects.toMatchObject({ reason: "submitted" })
      expect(h.exitSdk).not.toHaveBeenCalled()
      expect(withdrawals()).toHaveLength(1)
    })

    it("never takes an account-bound proof for the exit", async () => {
      await expect(
        claimSponsoredLink(deps, "fixture", undefined, boundProof(l2Address), {
          fundRegistration: true,
        }),
      ).rejects.toMatchObject({ reason: "proof" })
      expect(h.exitSdk).not.toHaveBeenCalled()
      await expect(fund()).rejects.toThrow(/sign in first/)
    })
  })
})
