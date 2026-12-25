// A USDC or USDT payout's recovery: refused before any prompt when this wallet's account does not open the payout's
// commitment, and recorded as recovered once its transaction lands.
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import { stablecoinUserPayload } from "@obsidion/sdk"
import { bytesToHex, getAddress, type Address, type Hex } from "viem"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { burnSeen, type BurnSeen } from "../../src/engine/withdrawals/withdrawalMessageEvents"
import { createWithdrawals } from "../../src/engine/withdrawals/withdrawals"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../src/engine/withdrawals/withdrawalRecord"
import type { WithdrawalEvent } from "../../src/engine/withdrawals/withdrawalTransition"
import { runStablecoinPayoutRecovery } from "../../src/oxide/stablecoinPayoutRecovery"

const EXECUTOR = getAddress(`0x${"5c".repeat(20)}`)
const ACCOUNT = getAddress(`0x${"ac".repeat(20)}`)
const RECIPIENT = getAddress(`0x${"0d".repeat(20)}`)
const TARGET = getAddress(`0x${"7a".repeat(20)}`)
const L2TX = `0x${"2b".repeat(32)}` as Hex
const RECOVERY_TX = `0x${"7e".repeat(32)}` as Hex
const salt = new Fr(11n)
const payout = {
  route: "USDC" as const,
  minOut: 9n,
  recovery: { account: ACCOUNT, salt },
  nonce: `0x${"9c".repeat(32)}` as Hex,
}

const release: WithdrawArgs = {
  content: {
    executor: EXECUTOR,
    userPayloadHash: `0x${"00".repeat(32)}`,
    amount: 100n,
    proverTip: 3n,
    randomness: 7n,
  },
  userPayload: bytesToHex(stablecoinUserPayload(EthAddress.fromString(RECIPIENT), payout)),
  relayerPayload: "0x",
  epochNumber: 1n,
  numCheckpointsInEpoch: 1n,
  leafIndex: 0n,
  path: [],
  checkpointNumber: 2n,
  withdrawalId: `0x${"1d".repeat(32)}`,
  teeSignature: "0x",
}

const { withdrawalId } = release

async function seeded() {
  const db = openDatabase(memoryBackend())
  const store = createWithdrawals({ db, now: () => Date.now() })
  await store.ready
  const seed = withdrawalRecord({
    localId: "w1",
    networkId: "0xnet",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1.0",
    tokenSymbol: "DAI",
    phase: "submitting",
    startTime: 1_700_000_000_000,
    deployment: {
      portal: `0x${"aa".repeat(20)}`,
      l2Token: `0x${"0b".repeat(32)}`,
      executor: EXECUTOR,
    },
    stablecoinPayout: { output: "USDC", minOut: "9", nonce: payout.nonce },
  } as WithdrawalBurnFields)
  await store.create(seed)
  await store.apply("w1", { type: "mined", l2TxHash: L2TX, blockNumber: 5 })
  return { ...store, db }
}

function deps(
  store: Awaited<ReturnType<typeof seeded>>,
  account: Address,
  { signAccount = async () => "0x01" as Hex, waitForReceipt = async () => true } = {},
) {
  const sent: Hex[] = []
  return {
    sent,
    run: async () =>
      runStablecoinPayoutRecovery({
        record: (await store.get(L2TX))!,
        release: async () => release,
        recovery: { account, salt },
        signAccount,
        target: TARGET,
        chainId: 1,
        chainNow: async () => 1_700_000_000n,
        channel: {
          sendTransaction: async (_to: Address, data: Hex) => {
            sent.push(data)
            return RECOVERY_TX
          },
          waitForReceipt,
        },
        db: store.db,
        store,
      }),
  }
}

describe("runStablecoinPayoutRecovery", () => {
  it("sends the account's recovery and records the payout recovered to the target", async () => {
    const store = await seeded()
    const { run } = deps(store, ACCOUNT)
    const seen: WithdrawalRecord[] = []
    store.list.subscribe(() => void seen.push(...store.list.get().records))
    expect(await run()).toBe(RECOVERY_TX)
    const recovered = {
      phase: "recovered",
      recoveryTxHash: RECOVERY_TX,
      recoveryTarget: TARGET,
      messages: [{ released: true }],
    }
    expect(await store.get(L2TX)).toMatchObject(recovered)
    // A crash between the release and the recovery would leave the first alone.
    expect(seen.find((r) => r.messages[0].released)).toMatchObject(recovered)
  })

  it.each<[string, (seen: BurnSeen) => WithdrawalEvent[]]>([
    ["a reorg took its burn back", () => [{ type: "demoted" }]],
    [
      "the tracker settled it",
      (seen) => [
        { type: "bound", identities: [{ withdrawalId }], ...seen },
        { type: "patch", fields: { phase: "finalizing_l1" } },
        { type: "messageReleased", withdrawalId, ...seen },
        {
          type: "settled",
          spent: [{ withdrawalId, outcome: { kind: "unknown" } }],
          fields: { phase: "done" },
          ...seen,
        },
      ],
    ],
  ])("leaves a record alone once %s while its receipt was awaited", async (_, events) => {
    const store = await seeded()
    let moved: WithdrawalRecord | undefined
    const waitForReceipt = async () => {
      for (const event of events(burnSeen((await store.get(L2TX))!)))
        moved = await store.apply(L2TX, event)
      return true
    }
    expect(await deps(store, ACCOUNT, { waitForReceipt }).run()).toBe(RECOVERY_TX)
    expect(moved).toBeDefined()
    expect(await store.get(L2TX)).toEqual(moved)
  })

  it("refuses an account the payout's commitment does not open, before anything is sent", async () => {
    const store = await seeded()
    const { run, sent } = deps(store, RECIPIENT)
    await expect(run()).rejects.toMatchObject({ code: "withdraw.recoveryAccountMismatch" })
    expect(sent).toEqual([])
    expect((await store.get(L2TX))?.phase).toBe("l2_mined")
  })

  it("surfaces a signer refusal without submitting", async () => {
    const store = await seeded()
    const before = await store.get(L2TX)
    const { run, sent } = deps(store, ACCOUNT, {
      signAccount: async () => {
        throw new Error("Finish setting up your account's passkey, then try again")
      },
    })
    await expect(run()).rejects.toThrow(/passkey/)
    expect(sent).toEqual([])
    expect(await store.get(L2TX)).toEqual(before)
  })

  it("leaves the record alone when the transaction reverts", async () => {
    const store = await seeded()
    const before = await store.get(L2TX)
    const { run, sent } = deps(store, ACCOUNT, { waitForReceipt: async () => false })
    await expect(run()).rejects.toMatchObject({ code: "tx.failed" })
    expect(sent).toHaveLength(1)
    expect(await store.get(L2TX)).toEqual(before)
  })
})
