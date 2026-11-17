/**
 * The burn behind every exit: its record exists before the burn, its hash is saved before the node
 * takes it, and a burn that fails leaves a record that says what happened.
 */
import { describe, expect, it, vi } from "vitest"
import { accountPersonalSignHash, predictAccountAddressLocally } from "@oxide/l1-contracts"
import { WalletError } from "@obsidion/core/errors"
import { ProvingStage, type OxideEnvTuple } from "@obsidion/core/types"
import type { ClaimSponsorContext, FpcRefuelTarget } from "@obsidion/sdk"
import { isAddressEqual, type Address, type Hex, type PublicClient } from "viem"
import { escrowLeg } from "../../../src/core/services/bridge/escrowLeg"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  burnContext,
  noteSponsoredBatch,
  planSwapLeg,
  runBurn,
  passkeySigningRecoverer,
  runSponsoredBurn,
  walletSwapRecoverer,
  type WithdrawKit,
} from "../../../src/core/services/bridge/withdrawalBurn"
import { PendingTxConflictError } from "../../../src/core/services/transactions/trackSubmission"
import { openDatabase } from "../../../src/engine/database"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import { runOperation } from "../../../src/engine/operationRun"
import { createOperations } from "../../../src/engine/operations"
import { createProver } from "../../../src/engine/prover"
import type { QueryEntry } from "../../../src/engine/query"
import type { Task } from "../../../src/engine/runtime"
import { fixed } from "../../../src/engine/service"
import { createWithdrawals } from "../../../src/engine/withdrawals"
import {
  deriveBootstrapKey,
  deriveSwapEscrowRecoverySalt,
} from "../../../src/oxide/oxideAccountKeys"

const HASH = `0x${"2a".repeat(32)}`
const EARLIER = `0x${"3b".repeat(32)}` as const
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const PORTAL = `0x${"70".repeat(20)}` as Address
const EXECUTOR = `0x${"e8".repeat(20)}` as Address
const L2_TOKEN = `0x${"11".repeat(32)}`
const TUPLE = {
  portal: PORTAL,
  plainWithdrawalExecutor: EXECUTOR,
  l2Token: L2_TOKEN,
  token: `0x${"da".repeat(20)}`,
} as unknown as OxideEnvTuple
const FEE = 10n ** 17n
const AMOUNT = 25n * 10n ** 18n
const SPONSOR = { railId: 2 } as unknown as ClaimSponsorContext
const OP = { operationId: "op-burn", flow: "withdraw", summary: "$25 to Ethereum" } as const
const SWAP_FACTORY = `0x${"fa".repeat(20)}` as Address
const SWAP_TUPLE = {
  ...TUPLE,
  swapEscrowFactoryV2: SWAP_FACTORY,
  l2Broadcaster: `0x${"1b".repeat(32)}`,
} as unknown as OxideEnvTuple
const SWAP_COMMIT = { relayerTip: 3n * 10n ** 18n, amountOut: 21_000_000n, decimals: 6 }
const RECOVERER = {
  account: `0x${"ac".repeat(20)}` as Address,
  secret: { toString: () => `0x${"22".repeat(32)}` },
}

const seed = (): Omit<WithdrawalRecord, "localId" | "operationId"> => ({
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "25",
  rawAmount: AMOUNT.toString(),
  relayerTip: "1",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "submitting",
  startTime: 1_000,
})

/** A session over in-memory stores, its node never answering a receipt, and the tracker wakes it saw. */
function open() {
  const db = openDatabase(memoryBackend())
  const now = () => Date.now()
  const woken: Task[] = []
  const tracker: Task = { name: "withdrawalTracker" }
  const node = {
    getTxReceipt: async () => {
      throw new Error("offline")
    },
  }
  const session = {
    wallet: fixed("wallet", { networkId: "0xnet", node } as never),
    withdrawals: createWithdrawals({ db, now }),
    operations: createOperations({ db, now }),
    db,
    page: { now: () => 5_000, prover: createProver({ now }) },
    wake: (task: Task) => woken.push(task),
    withdrawalTracker: tracker,
  }
  return { session, woken, tracker }
}
type Session = ReturnType<typeof open>["session"]

/** The wallet's send across its submit boundary: the hash is saved, Mining is reported, then `node` takes it. */
async function send(
  session: Session,
  operationId: string,
  onTxHash: (txHash: string) => Promise<void>,
  node: () => Promise<void> = async () => {},
) {
  await onTxHash(HASH)
  await session.page.prover.turn(async ({ stage }) => {
    stage(ProvingStage.Mining, operationId, HASH)
    await node()
  })
}

const operationState = (session: Session) =>
  session.operations.view.get().records.find((r) => r.operationId === OP.operationId)?.state

/** A burn whose sdk send throws `err` before it reaches the submit boundary. */
const refusedBurn = (session: Session, err: Error, ownAllowance?: boolean) =>
  runOperation(session, OP, (op) =>
    runBurn({
      op,
      session,
      record: seed(),
      ownAllowance,
      burn: async () => {
        throw err
      },
    }),
  )

describe("runBurn", () => {
  it("seeds the record before the burn and saves its hash before the node takes it", async () => {
    const { session, woken, tracker } = open()
    const seen: { seeded?: WithdrawalRecord; atNode?: WithdrawalRecord; operation?: string } = {}
    const { record, result } = await runOperation(session, OP, (op) =>
      runBurn({
        op,
        session,
        record: seed(),
        burn: async (seeded, onTxHash) => {
          seen.seeded = await session.withdrawals.get(seeded.localId)
          await send(session, op.operationId, onTxHash, async () => {
            seen.atNode = await session.withdrawals.get(seeded.localId)
            seen.operation = operationState(session)
          })
          return { txHash: HASH, blockNumber: 42 }
        },
      }),
    )

    expect(seen.seeded).toMatchObject({ phase: "submitting", operationId: OP.operationId })
    expect(seen.seeded?.l2TxHash).toBeUndefined()
    expect(seen.atNode?.l2TxHash).toBe(HASH)
    expect(seen.operation).toBe("sent")
    expect(result).toEqual({ txHash: HASH, blockNumber: 42 })
    expect(record).toMatchObject({ phase: "l2_mined", l2TxHash: HASH, blockNumber: 42 })
    expect(woken).toEqual([tracker])
  })

  it("leaves a burn the node may hold to the chain, unfailed", async () => {
    const { session, woken, tracker } = open()
    const { record, result } = await runOperation(session, OP, (op) =>
      runBurn({
        op,
        session,
        record: seed(),
        burn: async (_seeded, onTxHash) => {
          await send(session, op.operationId, onTxHash)
          throw new Error("socket hang up")
        },
      }),
    )

    expect(result).toBeUndefined()
    expect(await session.withdrawals.get(record.localId)).toMatchObject({
      phase: "submitting",
      l2TxHash: HASH,
    })
    expect(operationState(session)).toBe("sent")
    expect(woken).toEqual([tracker])
  })

  it("puts back to pending an earlier withdrawal the node still holds, and keeps no refused burn", async () => {
    const { session, woken, tracker } = open()
    await session.withdrawals.create({
      ...seed(),
      localId: "wdraw_earlier",
      networkId: "0xnet",
      l2TxHash: EARLIER,
      phase: "failed",
      failure: { code: "withdrawal.dropped" },
    })
    const refused = refusedBurn(
      session,
      new Error(`Nullifier conflict with existing tx ${EARLIER}`),
    )

    await expect(refused).rejects.toBeInstanceOf(PendingTxConflictError)
    await expect(refused).rejects.toMatchObject({ txHash: EARLIER })
    const left = await session.withdrawals.all()
    expect(left.map((r) => [r.localId, r.phase])).toEqual([["wdraw_earlier", "submitting"]])
    expect(woken).toEqual([tracker])
  })

  it("drops the seed of a burn cancelled before it was sent", async () => {
    const { session, woken } = open()
    await expect(refusedBurn(session, new Error("Cancelled"))).rejects.toThrow()
    expect(await session.withdrawals.all()).toEqual([])
    expect(woken).toEqual([])
  })

  it.each([
    ["insufficient fee payer balance", false, { code: "sponsorship.paused" }],
    ["allowance exhausted", undefined, { code: "sponsorship.allowanceExhausted" }],
    ["allowance exhausted", false, { code: "withdrawal.failed", detail: "allowance exhausted" }],
  ])(
    "fails a burn refused with %j (own allowance: %s) under a code",
    async (refusal, own, failure) => {
      const { session } = open()
      await expect(refusedBurn(session, new Error(refusal), own)).rejects.toThrow()
      const [record] = await session.withdrawals.all()
      expect(record).toMatchObject({ phase: "failed", failure })
    },
  )
})

/** A sponsored burn's kit over `session`, its executor serving `portal`. */
function kitOf(
  session: Session,
  {
    verdict = { compliant: true },
    portal = PORTAL,
    tuple = TUPLE,
  }: { verdict?: object; portal?: Address; tuple?: OxideEnvTuple } = {},
) {
  const entry = <T>(value: T) => ({ read: async () => value } as unknown as QueryEntry<T>)
  const screen = vi.fn(async () => verdict as never)
  const sponsor = vi.fn(async () => SPONSOR)
  const sponsorMined = vi.fn()
  const fetchTokenInformation = vi.fn(async () => ({ symbol: "oxDAI", decimals: 18 } as never))
  const exit = vi.fn(
    async (
      _to: { toString(): string },
      amount: string,
      _sponsor: ClaimSponsorContext,
      options: { operationId?: string; onTxHash?: (txHash: string) => Promise<void> },
    ) => {
      await send(session, options.operationId ?? "", options.onTxHash ?? (async () => {}))
      return { txHash: HASH, blockNumber: 42, amount: BigInt(amount) }
    },
  )
  const kit: WithdrawKit = {
    screener: { screen },
    account: {} as never,
    tokenService: { fetchTokenInformation, exitToL1PrivateSponsored: exit } as never,
    session,
    chain: {
      oxideTuple: entry(tuple),
      tokenMetadata: () => entry({ symbol: "DAI", decimals: 18 }),
      withdrawalExecutorAt: (address) =>
        entry({ address, kind: "plain", portal, fee: FEE, beneficiary: PORTAL } as never),
    },
    l1: () => ({} as PublicClient),
    sponsor,
    sponsorMined,
  }
  return { kit, screen, sponsor, sponsorMined, fetchTokenInformation, exit }
}

describe("burnContext", () => {
  it("re-screens the recipient on its chain before any sponsor or token read, and stops on a block", async () => {
    const { kit, screen, sponsor, fetchTokenInformation } = kitOf(open().session, {
      verdict: { compliant: false },
    })
    await expect(burnContext(kit, RECIPIENT, 8453)).rejects.toThrow()
    expect(screen).toHaveBeenCalledWith(RECIPIENT, 8453)
    expect(sponsor).not.toHaveBeenCalled()
    expect(fetchTokenInformation).not.toHaveBeenCalled()
  })

  it("refuses a recipient blocked with no reason as sweep.addressBlocked", async () => {
    const { kit } = kitOf(open().session, { verdict: { compliant: false } })
    const refused = await burnContext(kit, RECIPIENT).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(WalletError)
    expect(refused).toMatchObject({ code: "sweep.addressBlocked" })
  })

  it("refuses a recipient the screener gives a reason for as sweep.addressRefused, with that reason", async () => {
    const reason = "This address is on a sanctions list"
    const { kit } = kitOf(open().session, {
      verdict: { compliant: false, reason: { message: reason } },
    })
    const refused = await burnContext(kit, RECIPIENT).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(WalletError)
    expect(refused).toMatchObject({
      code: "sweep.addressRefused",
      message: reason,
      data: { reason },
    })
  })

  it("stops when the screener cannot answer", async () => {
    const { kit, screen, sponsor } = kitOf(open().session)
    screen.mockRejectedValueOnce(new Error("screening down"))
    await expect(burnContext(kit, RECIPIENT)).rejects.toThrow()
    expect(sponsor).not.toHaveBeenCalled()
  })
})

describe("runSponsoredBurn", () => {
  it("burns to the recipient with the executor's fee on the record, and notes the sponsor once mined", async () => {
    const { session } = open()
    const { kit, sponsorMined, exit } = kitOf(session)
    const ctx = await burnContext(kit, RECIPIENT)
    const stages: string[] = []
    const { record, mined } = await runOperation(session, OP, (op) =>
      runSponsoredBurn(op, kit, ctx, { recipient: RECIPIENT, amount: AMOUNT }, (stage) =>
        stages.push(stage),
      ),
    )

    expect(mined).toBe(true)
    expect(record).toMatchObject({
      phase: "l2_mined",
      rawAmount: AMOUNT.toString(),
      withdrawalFee: FEE.toString(),
      tokenSymbol: "DAI",
      deployment: { portal: PORTAL, l2Token: L2_TOKEN, executor: EXECUTOR },
    })
    expect(exit.mock.calls[0]?.[0].toString()).toBe(RECIPIENT)
    expect(exit.mock.calls[0]?.[2]).toBe(SPONSOR)
    expect(sponsorMined).toHaveBeenCalledWith(SPONSOR)
    expect(stages).toEqual(["proving", "submitting"])
  })

  it("refuses an executor that serves another portal before any record exists", async () => {
    const { session } = open()
    const { kit, exit } = kitOf(session, { portal: `0x${"0c".repeat(20)}` as Address })
    const ctx = await burnContext(kit, RECIPIENT)
    await expect(
      runOperation(session, OP, (op) =>
        runSponsoredBurn(op, kit, ctx, { recipient: RECIPIENT, amount: AMOUNT }, () => {}),
      ),
    ).rejects.toThrow()
    expect(await session.withdrawals.all()).toEqual([])
    expect(exit).not.toHaveBeenCalled()
  })
})

describe("planSwapLeg", () => {
  it.each([
    ["USDC", 0n],
    ["USDT", 0n],
    ["ETH", 0n],
    ["DAI", 10n ** 18n],
  ] as const)(
    "burns a %s leg (gas %s) to the escrow the tracker derives back from the record",
    async (output, daiForGas) => {
      const { session } = open()
      const { kit, exit } = kitOf(session, { tuple: SWAP_TUPLE })
      const ctx = await burnContext(kit, RECIPIENT)
      const swap = await planSwapLeg(
        kit.chain,
        async () => RECOVERER,
        output,
        RECIPIENT,
        AMOUNT,
        SWAP_COMMIT,
        ctx.tuple,
        0n,
        daiForGas,
      )
      const burn = { recipient: RECIPIENT, amount: AMOUNT, swap, swapCommit: SWAP_COMMIT }
      const { record } = await runOperation(session, OP, (op) =>
        runSponsoredBurn(op, kit, ctx, burn, () => {}),
      )

      const stored = await session.withdrawals.get(record.localId)
      expect(stored).toMatchObject({
        swapOutput: output,
        swapEstimatedOut: SWAP_COMMIT.amountOut.toString(),
        swapOutputDecimals: SWAP_COMMIT.decimals,
      })
      const leg = escrowLeg(stored!)
      expect(leg).toMatchObject({
        kind: "swap",
        factory: SWAP_FACTORY,
        relayerTip: SWAP_COMMIT.relayerTip,
        args: { layout: "v2", args: { recipient: RECIPIENT, daiForGas } },
      })
      expect(isAddressEqual(exit.mock.calls[0]![0].toString() as Address, leg!.escrow)).toBe(true)
      expect(swap!.plan.recovery).toEqual({
        account: RECOVERER.account,
        salt: deriveSwapEscrowRecoverySalt(RECOVERER.secret, stored!.swapNonce as Hex),
      })
    },
  )

  it("plans no leg for DAI without a gas swap, and refuses a swap without its simulated tip", async () => {
    const { kit } = kitOf(open().session, { tuple: SWAP_TUPLE })
    const plan = (output: "DAI" | "USDC", commit?: typeof SWAP_COMMIT) =>
      planSwapLeg(kit.chain, async () => RECOVERER, output, RECIPIENT, AMOUNT, commit)

    await expect(plan("DAI", SWAP_COMMIT)).resolves.toBeUndefined()
    await expect(plan("USDC")).rejects.toMatchObject({
      name: "WalletError",
      code: "bridge.quoteFailed",
    })
  })
})

describe("walletSwapRecoverer", () => {
  it("recovers as the account the factory predicts for the secret's bootstrap key", async () => {
    const factory = `0x${"fc".repeat(20)}` as Address
    const l1 = {
      readContract: async ({ address, args }: { address: Address; args: [Address] }) =>
        predictAccountAddressLocally(address, args[0]),
    } as unknown as PublicClient
    const tuple = { ...TUPLE, accountFactory: factory } as unknown as OxideEnvTuple
    await expect(walletSwapRecoverer(l1, tuple, RECOVERER.secret)).resolves.toEqual({
      account: predictAccountAddressLocally(factory, deriveBootstrapKey(RECOVERER.secret).address),
      secret: RECOVERER.secret,
    })
  })
})

describe("passkeySigningRecoverer", () => {
  it("signs the account's digest on the chain with the account's installed passkey", async () => {
    const key = { qx: `0x${"01".repeat(32)}` as Hex, qy: `0x${"02".repeat(32)}` as Hex }
    const reader = {
      getCode: async () => "0x01" as Hex,
      readAuthKeys: async () => [{ key, metadata: "0x" as Hex }],
    }
    const sign = vi.fn(async () => ({
      r: `0x${"03".repeat(32)}` as Hex,
      s: `0x${"04".repeat(32)}` as Hex,
      challengeIndex: 1n,
      typeIndex: 2n,
      authenticatorData: "0x" as Hex,
      clientDataJSON: "{}",
    }))
    const recoverer = passkeySigningRecoverer(RECOVERER, {
      reader,
      chainId: 31337,
      passkey: { key, sign },
    })
    expect(recoverer).toMatchObject(RECOVERER)
    await expect(recoverer.signAccount(RECOVERER.account, HASH as Hex)).resolves.toMatch(/^0x/)
    expect(sign).toHaveBeenCalledWith(
      accountPersonalSignHash(RECOVERER.account, 31337, HASH as Hex),
    )
  })
})

describe("noteSponsoredBatch", () => {
  const fpc = { toString: () => "0x" + "f0".repeat(32) }
  const mined = (subscribe: boolean) =>
    ({
      subscribe,
      fpcAddress: fpc,
      railId: 2,
      fpcArtifact: { name: "ClaimFPC" },
    } as unknown as ClaimSponsorContext)

  it.each([true, false])(
    "owes the FPC its fuel, and notes the subscription only when the batch subscribed (%s)",
    (subscribe) => {
      const subscriptions: unknown[][] = []
      const owed: FpcRefuelTarget[] = []
      noteSponsoredBatch(
        {
          subscribed: (...args) => void subscriptions.push(args),
          oweFpcRefuel: (target) => void owed.push(target),
        },
        mined(subscribe),
        "withdrawal",
      )
      expect(owed).toEqual([{ address: fpc, artifact: { name: "ClaimFPC" } }])
      expect(subscriptions).toEqual(subscribe ? [[fpc, 2]] : [])
    },
  )

  it("never fails the mined batch when a note throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const notes = {
      subscribed: () => {
        throw new Error("subscription store down")
      },
      oweFpcRefuel: () => {},
    }
    expect(() => noteSponsoredBatch(notes, mined(true), "withdrawal")).not.toThrow()
    warn.mockRestore()
  })
})
