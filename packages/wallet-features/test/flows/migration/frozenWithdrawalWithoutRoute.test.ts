/**
 * A frozen source of another Aztec generation whose destination publishes no migration feature for
 * it: a withdrawal opens it through each entry point, and an upgrade does not. The composition, the
 * sdk sources and the runtime adapter are real; the page, the migration session's composer and the
 * generation's refund runtime are fakes.
 */
import { describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple, SourceRefundRuntime } from "@obsidion/core/types"
import { memoryStore } from "@obsidion/front-core/headless"
import {
  FrozenMetadataMigrationSource,
  FrozenWithdrawalSource,
  nextFrozenSelfRefund,
} from "@obsidion/sdk"
import { refundFrozenDeposit } from "../../../src/flows/deposit/frozenDepositRefund"
import {
  createWebMetadataMigration,
  type MigrationSteps,
} from "../../../src/flows/migration/createWebMetadataMigration"
import { openOldVersionExit } from "../../../src/flows/migration/oldVersionWithdraw"
import { selfRefundOldVersionWithdrawal } from "../../../src/flows/withdraw/oldVersionSelfRefund"

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const SOURCE = addr("51")
const DESTINATION = addr("de")
const DAI = addr("da")
const RECIPIENT = addr("12")
/** The user's own L1 wallet, which sends each refund. */
const OWN_WALLET = addr("7a")
const TX_HASH = `0x${"aa".repeat(32)}` as `0x${string}`
const REFUND_CALLDATA = "0xabcd"
const NOTE = { id: "0x01", amount: String(30n * 10n ** 18n), kind: "note" as const }
const DEPOSIT = {
  id: "0x02",
  amount: String(20n * 10n ** 18n),
  kind: "frozen-deposit" as const,
  leafIndex: "7",
}

const historic = { portal: SOURCE, token: DAI, l2Token: addr("07") } as unknown as OxideEnvTuple
const current = { portal: DESTINATION } as unknown as OxideEnvTuple
const migrationFeature = {
  id: "fea-migration-dai",
  project: "migration",
  bridges: { destination: "brg-dai" },
  contracts: { migrationExecutor: addr("e1") },
  variables: { sourcePortal: SOURCE },
}

const client = {
  getBlockNumber: async () => 9n,
  readContract: async ({ functionName }: { functionName: string }) => {
    const reads: Record<string, unknown> = { UNDERLYING: DAI, symbol: "DAI", decimals: 18 }
    if (!(functionName in reads)) throw new Error(`unexpected read of ${functionName}`)
    return reads[functionName]
  },
}

/**
 * The account on a frozen v5 portal that holds a note and a swept deposit. `spent` holds what a
 * refund on L1 took, which the portal no longer refunds.
 */
function v5Source() {
  const spent = new Set<string>()
  let built: string[] = []
  const runtime: SourceRefundRuntime = {
    identity: "v5",
    validate: async () => {},
    candidates: async () => ({
      maxNotesPerBatch: 10,
      maxBatchAmount: String(10n ** 24n),
      candidates: [NOTE, DEPOSIT].filter((c) => !spent.has(c.id)),
    }),
    plainExecutorCall: async () => ({
      executor: addr("9a"),
      userPayload: `0x${"01".repeat(64)}`,
      relayerPayload: `0x${"02".repeat(64)}`,
    }),
    build: async ({ ids }: { ids: string[] }) => {
      built = ids
      const amount = [NOTE, DEPOSIT]
        .filter((c) => ids.includes(c.id))
        .reduce((sum, c) => sum + BigInt(c.amount), 0n)
      return {
        amount: String(amount),
        operation: { target: SOURCE, payoutToken: DAI, calldata: REFUND_CALLDATA },
      }
    },
    refunded: async (ids) => ids.every((id) => spent.has(id)),
  }
  const channel = {
    target: OWN_WALLET,
    sendTransaction: async () => {
      built.forEach((id) => spent.add(id))
      return TX_HASH
    },
    waitForReceipt: async () => true,
  }
  return { runtime, channel }
}

function fixture(features: unknown[]) {
  const v5 = v5Source()
  const refundRuntime = vi.fn(async () => v5.runtime)
  const deployment = { bridges: [{ id: "brg-dai", portal: DESTINATION }], features }
  const saved = new Map<string, string>()
  const page = {
    config: { network: "sandbox", oxideProfile: { portal: DESTINATION } },
    now: () => 1,
    chain: {
      l1Client: () => client,
      l1MulticallClient: () => client,
      oxideDeployment: { read: async () => ({ deployment }) },
      oxideEnv: { read: async () => ({ env: { namePortalRecipient: `0x${"0e".repeat(32)}` } }) },
      feeTokenBridgeTuple: { read: async () => current },
      retiredRollupSources: { read: async () => [historic] },
    },
    platform: {
      session: { stillCommitted: () => true },
      storage: {
        account: {
          getItem: async (key: string) => saved.get(key) ?? null,
          setItem: async (key: string, value: string) => void saved.set(key, value),
        },
        locks: {
          hold: (_: string, fn: () => Promise<unknown>) => fn(),
          holdIfFree: (_: string, fn: (held: boolean) => Promise<unknown>) => fn(true),
        },
      },
      generations: { withSigner: (_: unknown, step: () => Promise<unknown>) => step() },
      startProver: async () => {},
    },
  }
  const context = {
    destination: {
      portal: DESTINATION,
      generation: { depositSIPAFactory: addr("f0") },
      rollupVersion: 6n,
    },
    migration: { user: "0xuser" },
    owner: addr("0a"),
  }
  // The composer hands the host's source factory its context, as the front-core one does.
  const steps = {
    session: async (o: Parameters<MigrationSteps["session"]>[0]) => ({
      source: await o.source(context as never, {} as never, (sign) => sign as never),
    }),
  } as unknown as MigrationSteps
  const passkey = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
  const open = (withdrawal: boolean) => (tipRecipient?: `0x${string}`) =>
    createWebMetadataMigration({
      wallet: {} as never,
      account: { getAddress: () => "0xacct", getAuthProvider: () => passkey } as never,
      deposits: { get: async () => undefined },
      auth: {
        sessionKeys: async () => ({ secretKey: "msk", authProvider: passkey }),
        signMetadataChallenge: vi.fn(),
      } as never,
      own: {
        page,
        namespace: { id: "wallet" },
        device: { get: () => ({ credentialId: "cred" }) },
        balanceStore: { write: async () => true },
      } as never,
      sourceChain: async () => ({ kind: "generation", session: { refundRuntime } } as never),
      handle: undefined,
      contractService: {} as never,
      toTokenService: {} as never,
      historic,
      current,
      withdrawal,
      tipRecipient,
      steps,
    })
  const ws = { source: historic, open: open(true) }
  return { page, ws, upgrade: open(false), refundRuntime, ...v5 }
}

describe("a frozen v5 source with no migration feature on its destination", () => {
  it("opens for a withdrawal with the generation's refund runtime, symbol and decimals", async () => {
    const f = fixture([])
    const exit = await openOldVersionExit(f.page as never, f.ws, OWN_WALLET)

    expect(exit).toMatchObject({ symbol: "DAI", decimals: 18 })
    expect((await exit.runtime.candidates({ fresh: true })).candidates).toEqual([NOTE, DEPOSIT])
    const next = await nextFrozenSelfRefund(exit.runtime, RECIPIENT)
    expect(next.refund).toMatchObject({ to: SOURCE, data: REFUND_CALLDATA })
  })

  it("only reads a source that was opened with nobody to submit its refunds", async () => {
    const f = fixture([])
    const exit = await openOldVersionExit(f.page as never, f.ws)

    expect((await exit.runtime.candidates({ fresh: true })).candidates).toEqual([NOTE, DEPOSIT])
    await expect(nextFrozenSelfRefund(exit.runtime, RECIPIENT)).rejects.toMatchObject({
      code: "invariant",
    })
  })

  it("refuses an upgrade before it builds the source's runtime", async () => {
    const f = fixture([])
    await expect(f.upgrade()).rejects.toMatchObject({ code: "migration.noRoute" })
    expect(f.refundRuntime).not.toHaveBeenCalled()
  })

  it("opens both the upgrade and the withdrawal once the feature is published", async () => {
    const f = fixture([migrationFeature])
    const upgrade = (await f.upgrade()).source
    const withdrawal = (await f.ws.open()).source

    expect(upgrade).toBeInstanceOf(FrozenMetadataMigrationSource)
    expect(withdrawal).toBeInstanceOf(FrozenWithdrawalSource)
    expect((withdrawal as FrozenWithdrawalSource).runtime.migration?.sourcePortal).toBe(SOURCE)
  })

  it("sends a zk.money refund from the user's own wallet with Process manually", async () => {
    const f = fixture([])
    const refund = { portal: SOURCE, ids: [NOTE.id], usd: "0", l2TxHash: "0xl2" }
    const record = {
      id: "w1",
      startTime: 0,
      to: RECIPIENT,
      feeUsd: "0",
      fromBlock: "1",
      refunds: [refund],
      phase: "sending" as const,
    }
    const saveRun = vi.fn(async () => {})

    const hash = await selfRefundOldVersionWithdrawal(record, refund, {
      channel: f.channel,
      open: (tipRecipient) => openOldVersionExit(f.page as never, f.ws, tipRecipient),
      settle: async () => record,
      saveRun,
    })

    expect(hash).toBe(TX_HASH)
    expect(saveRun).toHaveBeenCalledWith("w1", refund, hash)
    const after = await openOldVersionExit(f.page as never, f.ws)
    expect((await after.runtime.candidates({ fresh: true })).candidates).toEqual([DEPOSIT])
  })

  it("refunds a frozen deposit from Settings", async () => {
    const f = fixture([])
    const moves = {
      view: memoryStore({ records: [], loaded: true, failed: false }).readonly,
      apply: async () => undefined,
    }

    const result = await refundFrozenDeposit(
      { moves, page: f.page } as never,
      { source: f.ws, leafIndexes: [DEPOSIT.leafIndex], amount: 0n, symbol: "DAI", decimals: 18 },
      RECIPIENT,
      f.channel,
    )

    expect(result).toMatchObject({ refunded: BigInt(DEPOSIT.amount), stranded: 0n })
    expect(result.hashes).toHaveLength(1)
  })
})
