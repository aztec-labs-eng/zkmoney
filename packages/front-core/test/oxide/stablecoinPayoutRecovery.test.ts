// A USDC or USDT payout's recovery, and a multi-step executor withdrawal's: refused before any prompt when this wallet's
// account does not open the payout's commitment, and recorded as recovered once its transaction lands.
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { encodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { stablecoinUserPayload } from "@obsidion/sdk"
import { bytesToHex, decodeFunctionData, getAddress, type Address, type Hex } from "viem"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { createWithdrawals } from "../../src/engine/withdrawals/withdrawals"
import {
  runExecutorWithdrawalRecovery,
  runStablecoinPayoutRecovery,
} from "../../src/oxide/stablecoinPayoutRecovery"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"

const EXECUTOR = getAddress(`0x${"5c".repeat(20)}`)
const ACCOUNT = getAddress(`0x${"ac".repeat(20)}`)
const RECIPIENT = getAddress(`0x${"0d".repeat(20)}`)
const TARGET = getAddress(`0x${"7a".repeat(20)}`)
const L2TX = `0x${"2b".repeat(32)}` as Hex
const RECOVERY_TX = `0x${"7e".repeat(32)}` as Hex
const PORTAL = getAddress(`0x${"aa".repeat(20)}`)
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

async function seeded() {
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  await store.ready
  await store.create({
    localId: "w1",
    networkId: "0xnet",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1.0",
    tokenSymbol: "DAI",
    phase: "submitting",
    startTime: 1_700_000_000_000,
    deployment: {
      portal: PORTAL,
      l2Token: `0x${"0b".repeat(32)}`,
      executor: EXECUTOR,
    },
    stablecoinPayout: { output: "USDC", minOut: "9", nonce: payout.nonce },
  } as WithdrawalRecord)
  await store.apply("w1", { type: "mined", l2TxHash: L2TX, blockNumber: 5 })
  return store
}

function deps(
  store: Awaited<ReturnType<typeof seeded>>,
  account: Address,
  { signAccount = async () => "0x01" as Hex, lands = true } = {},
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
          waitForReceipt: async () => lands,
        },
        store,
      }),
  }
}

describe("runStablecoinPayoutRecovery", () => {
  it("sends the account's recovery and records the payout recovered to the target", async () => {
    const store = await seeded()
    const { run } = deps(store, ACCOUNT)
    expect(await run()).toBe(RECOVERY_TX)
    expect(await store.get(L2TX)).toMatchObject({
      phase: "recovered",
      recoveryTxHash: RECOVERY_TX,
      recoveryTarget: TARGET,
    })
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
    const { run, sent } = deps(store, ACCOUNT, { lands: false })
    await expect(run()).rejects.toMatchObject({ code: "tx.failed" })
    expect(sent).toHaveLength(1)
    expect(await store.get(L2TX)).toEqual(before)
  })
})

describe("runExecutorWithdrawalRecovery", () => {
  const multiStep: WithdrawArgs = {
    ...release,
    userPayload: bytesToHex(
      encodeMultiStepPayload({
        relayerTip: 0n,
        recoveryCommitment: deriveRecoveryCommitment(
          salt,
          EthAddress.fromString(ACCOUNT),
        ).toString() as Hex,
        remainderRecipient: RECIPIENT,
        transfers: [],
        steps: [],
      }),
    ),
  }

  async function seededSwap() {
    const store = await seeded()
    await store.apply(L2TX, {
      type: "patch",
      fields: {
        stablecoinPayout: undefined,
        executorSwap: {
          executor: EXECUTOR,
          nonce: payout.nonce,
          minOut: "1",
          wethAdapter: EXECUTOR,
        },
      },
    })
    return store
  }

  function run(store: Awaited<ReturnType<typeof seeded>>, account: Address) {
    const sent: { to: Address; data: Hex }[] = []
    const done = (async () =>
      runExecutorWithdrawalRecovery({
        record: (await store.get(L2TX))!,
        release: async () => multiStep,
        recovery: { account, salt },
        signAccount: async () => "0x01",
        target: TARGET,
        chainId: 1,
        chainNow: async () => 1_700_000_000n,
        channel: {
          sendTransaction: async (to: Address, data: Hex) => {
            sent.push({ to, data })
            return RECOVERY_TX
          },
          waitForReceipt: async () => true,
        },
        store,
      }))()
    return { sent, done }
  }

  it("sends the executor's recover from the burn's portal to the target, and records it recovered", async () => {
    const store = await seededSwap()
    const { sent, done } = run(store, ACCOUNT)
    expect(await done).toBe(RECOVERY_TX)
    const [call] = sent
    expect(call!.to).toBe(EXECUTOR)
    const { functionName, args } = decodeFunctionData({
      abi: MultiStepExecutorAbi,
      data: call!.data,
    })
    expect(functionName).toBe("recover")
    expect(args).toContain(PORTAL)
    expect(args).toContain(TARGET)
    expect(await store.get(L2TX)).toMatchObject({ phase: "recovered", recoveryTarget: TARGET })
  })
})
