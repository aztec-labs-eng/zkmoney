/** A burn writes its withdrawal to the session it was handed, whichever session is current. */
import { afterEach, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { ProvingStage } from "@obsidion/core/types"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { TxRejectedError, type WithdrawalIdentity } from "@obsidion/sdk"
import {
  stampWithdrawal,
  type WithdrawalBurnFields,
  type WithdrawalPhase,
} from "@obsidion/front-core"
import { runOperation } from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { runBurn } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { handOffAccount } from "../../../src/session/session"
import { assignReads } from "../../support/fakeReads"
import { testPage, closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"

const L2_TX = `0x${"2a".repeat(32)}`
/** The burn as the tracker reads it once a block holds it. */
const MINED = { type: "mined", l2TxHash: L2_TX, blockNumber: 42 } as const
const LIFETIME_MS = 3_600_000
const seed: Omit<WithdrawalBurnFields, "localId" | "operationId"> = {
  recipient: "0x00000000000000000000000000000000000000ee",
  recipientProvenance: "saved-recipient",
  amount: "25",
  rawAmount: (25n * 10n ** 18n).toString(),
  relayerTip: "1",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "submitting",
  startTime: 1_700_000_000_000,
}

afterEach(closeTestSession)

it("keeps a visitor's burn in the visitor's session after a sign-in makes another current", async () => {
  const visitor = openTestSession({ auth: {}, wallet: { networkId: "0xnet", node: {} } })
  await writeDeviceKeys(testPage().database, { storageId: "account-a" })
  const account = handOffAccount(visitor, {} as never)
  let mine!: () => void
  const burning = runOperation(
    visitor,
    flowCancelled(visitor.page.platform),
    { operationId: "op-burn", flow: "withdraw", summary: "25 DAI" },
    (op) =>
      runBurn({
        op,
        session: visitor,
        record: seed,
        burn: async (_record, onTxHash) => {
          await onTxHash(L2_TX)
          await new Promise<void>((resolve) => (mine = resolve))
          return { txHash: L2_TX, blockNumber: MINED.blockNumber }
        },
      }),
  )
  await expect.poll(() => mine).toBeDefined()
  mine()
  const { record } = await burning

  expect(account.namespace.id).toBe("account-a")
  expect(await visitor.withdrawals.get(record.localId)).toMatchObject({
    l2TxHash: L2_TX,
    blockNumber: MINED.blockNumber,
  })
  expect(await account.withdrawals.get(record.localId)).toBeUndefined()
})

const INACTIVE = "This tab is not the active zk.money tab: it is passive"

it.each([
  [
    "keeps the code of a refusal that has one",
    new WalletError("withdrawal.inactiveTab", INACTIVE),
    { code: "withdrawal.inactiveTab", detail: INACTIVE },
  ],
  [
    "records any other failure as withdrawal.failed, whatever its text says",
    new Error(INACTIVE),
    { code: "withdrawal.failed", detail: INACTIVE },
  ],
  [
    "records a passkey refusal as withdrawal.failed, its code kept as the detail",
    new WalletError("passkey.relatedOrigin"),
    { code: "withdrawal.failed", detail: "passkey.relatedOrigin" },
  ],
])("a burn that never went out %s", async (_case, thrown, failure) => {
  const session = openTestSession({ auth: {}, wallet: { networkId: "0xnet", node: {} } })
  const burning = runOperation(
    session,
    flowCancelled(session.page.platform),
    { operationId: "op-burn", flow: "withdraw", summary: "25 DAI" },
    (op) =>
      runBurn({
        op,
        session,
        record: seed,
        localId: "burn-refused",
        burn: async () => {
          throw thrown
        },
      }),
  )

  await expect(burning).rejects.toBe(thrown)
  expect(await session.withdrawals.get("burn-refused")).toMatchObject({ phase: "failed", failure })
})

const DROPPED = new Error(`Transaction ${L2_TX} was dropped. Reason: Tx dropped by P2P node`)
const REVERTED = new Error(`Transaction ${L2_TX} was reverted`)
const REFUSED = new TxRejectedError(L2_TX, new Error("Invalid tx: Insufficient fee per gas"), [
  "Insufficient fee per gas",
])
const dropped = { status: TxStatus.DROPPED }
const reverted = { status: TxStatus.CHECKPOINTED, executionResult: TxExecutionResult.REVERTED }
const NONCE = L2_TX as `0x${string}`
const SKY_MOVE = {
  skyMove: {
    direction: "in",
    factory: `0x${"fa".repeat(20)}`,
    recipientCommitment: NONCE,
    recoveryCommitment: NONCE,
    relayerTip: "0",
    nonce: NONCE,
  },
} as const
const VAULT_MOVE = { vaultMove: { holdingId: "vault", nonce: NONCE } } as const

/** What the node still answers of a burn, and what the wallet makes of the failure. */
interface SentBurn {
  flow: "withdraw" | "savings"
  /** What the record holds beside a plain withdrawal's fields. */
  fields?: Partial<WithdrawalBurnFields>
  /** The backup funding saves its burn's hash itself, not through the stamp `burn` is handed. */
  ownStamp?: true
  receipt: { status: TxStatus; executionResult?: TxExecutionResult }
  /** The tracker sees the burn mined while its receipt is read. */
  minesMeanwhile?: true
  /** Whether L1 released the withdrawal the burn named as it was sent, past its expiry. */
  released?: () => Promise<boolean>
  thrown: Error
  phase: WithdrawalPhase
}

const MOVE = { flow: "savings", fields: SKY_MOVE } as const

const WITHDRAWAL: WithdrawalIdentity = {
  withdrawalId: `0x${"1d".repeat(32)}`,
  amount: 25n * 10n ** 18n,
  messageHash: `0x${"a7".repeat(32)}`,
  finalizationRequest: "0xfeed",
}

/** `name`, which only L1 can still say landed: a node answers it dropped, and it can no longer wait. */
function asksL1(name: string, fields?: Partial<WithdrawalBurnFields>): [string, SentBurn][] {
  const sent = { flow: "withdraw", fields, receipt: dropped, thrown: DROPPED } as const
  const down = () => Promise.reject(new Error("rpc down"))
  return [
    [
      `leaves ${name} to the chain while L1 shows its release`,
      { ...sent, released: async () => true, phase: "submitting" },
    ],
    [
      `leaves ${name} to the chain while L1 cannot be asked`,
      { ...sent, released: down, phase: "submitting" },
    ],
    [
      `fails ${name} once L1 shows no release`,
      { ...sent, released: async () => false, phase: "failed" },
    ],
  ]
}

it.each<[string, SentBurn]>([
  [
    "leaves a Sky move's burn a node answers dropped to the chain",
    {
      ...MOVE,
      receipt: dropped,
      thrown: DROPPED,
      phase: "submitting",
    },
  ],
  [
    "leaves a vault move's burn a node answers dropped to the chain",
    {
      flow: "savings",
      fields: VAULT_MOVE,
      receipt: dropped,
      thrown: DROPPED,
      phase: "submitting",
    },
  ],
  [
    "leaves a withdrawal's burn a node answers dropped to the chain",
    {
      flow: "withdraw",
      receipt: dropped,
      thrown: DROPPED,
      phase: "submitting",
    },
  ],
  [
    "fails a link's burn a node answers dropped",
    {
      flow: "withdraw",
      fields: { source: "paylink" },
      receipt: dropped,
      thrown: DROPPED,
      phase: "failed",
    },
  ],
  [
    "fails a backup's burn a node answers dropped",
    {
      flow: "withdraw",
      fields: { intent: "backup" },
      ownStamp: true,
      receipt: dropped,
      thrown: DROPPED,
      phase: "failed",
    },
  ],
  [
    "fails a withdrawal's burn whose inclusion reverted",
    {
      flow: "withdraw",
      receipt: reverted,
      thrown: REVERTED,
      phase: "failed",
    },
  ],
  [
    "fails a withdrawal's burn the node refused, which never went out",
    {
      flow: "withdraw",
      receipt: dropped,
      thrown: REFUSED,
      phase: "failed",
    },
  ],
  [
    "fails a move's burn whose inclusion reverted",
    {
      ...MOVE,
      receipt: reverted,
      thrown: REVERTED,
      phase: "failed",
    },
  ],
  [
    "fails a move's burn the node refused, which never went out",
    {
      ...MOVE,
      receipt: dropped,
      thrown: REFUSED,
      phase: "failed",
    },
  ],
  [
    "fails a burn its flow stamped whose inclusion reverted",
    {
      flow: "withdraw",
      ownStamp: true,
      receipt: reverted,
      thrown: REVERTED,
      phase: "failed",
    },
  ],
  [
    "leaves a burn that mined while its receipt was read",
    {
      flow: "withdraw",
      ownStamp: true,
      receipt: reverted,
      minesMeanwhile: true,
      thrown: REVERTED,
      phase: "l2_mined",
    },
  ],
  ...asksL1("a withdrawal's expired burn"),
  ...asksL1("a link's burn", { source: "paylink" }),
])("a burn sent past its hash %s", async (_case, sent) => {
  const node = {
    getTxReceipt: async () => {
      if (sent.minesMeanwhile) await session.withdrawals.apply("burn-sent", MINED)
      return sent.receipt
    },
  }
  const session = openTestSession({ auth: {}, wallet: { networkId: "0xnet", node } })
  const expiresAtMs = session.page.now() + LIFETIME_MS
  const { released } = sent
  const tx = released ? { expiresAtMs: seed.startTime, withdrawals: [WITHDRAWAL] } : { expiresAtMs }
  if (released)
    assignReads(session.page.chain, {
      withdrawalRails: () => ({ deployment: {}, finalizationReader: { isSpent: released } }),
    })
  const burning = runOperation(
    session,
    flowCancelled(session.page.platform),
    { operationId: "op-burn", flow: sent.flow, summary: "25 DAI" },
    (op) =>
      runBurn({
        op,
        session,
        record: { ...seed, ...sent.fields },
        localId: "burn-sent",
        burn: async (_record, onTxHash) => {
          if (sent.ownStamp) await stampWithdrawal(session, "burn-sent", L2_TX)
          else await onTxHash(L2_TX, tx)
          await session.page.prover.turn(async ({ stage }) => {
            stage(ProvingStage.Mining, op.operationId, L2_TX)
          })
          throw sent.thrown
        },
      }),
  )

  // One that may still land resolves with no result, and any other failure is the caller's to show.
  const waits = sent.phase === "submitting"
  if (waits) await expect(burning).resolves.not.toHaveProperty("result")
  else await expect(burning).rejects.toBe(sent.thrown)
  expect(await session.withdrawals.get("burn-sent")).toMatchObject({
    phase: sent.phase,
    l2TxHash: L2_TX,
  })
  // The operation waits with its record.
  const operation = await session.operations.get("op-burn")
  expect(operation).toMatchObject(waits ? { state: "sent", txHash: L2_TX } : { state: "failed" })
})

it("a burn the tracker moved on before its flow marks it mined stands, and still reads as mined", async () => {
  const session = openTestSession({ auth: {}, wallet: { networkId: "0xnet", node: {} } })
  const { withdrawals } = session
  const { result } = await runOperation(
    session,
    flowCancelled(session.page.platform),
    { operationId: "op-burn", flow: "withdraw", summary: "25 DAI" },
    (op) =>
      runBurn({
        op,
        session,
        record: seed,
        localId: "burn-sent",
        burn: async (_record, onTxHash) => {
          await onTxHash(L2_TX)
          return { txHash: L2_TX, blockNumber: MINED.blockNumber }
        },
        minedFigures: async () => {
          await withdrawals.apply("burn-sent", MINED)
          await withdrawals.apply("burn-sent", {
            type: "patch",
            fields: { phase: "awaiting_proven" },
          })
          return undefined
        },
      }),
  )

  expect(result).toMatchObject({ blockNumber: MINED.blockNumber })
  expect(await withdrawals.get("burn-sent")).toMatchObject({ phase: "awaiting_proven" })
})
