/** A burn writes its withdrawal to the session it was handed, whichever session is current. */
import { afterEach, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { ProvingStage } from "@obsidion/core/types"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { TxRejectedError } from "@obsidion/sdk"
import { stampWithdrawal, type WithdrawalBurnFields } from "@obsidion/front-core"
import { runOperation } from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { runBurn } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { handOffAccount } from "../../../src/session/session"
import { testPage, closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"

const L2_TX = `0x${"2a".repeat(32)}`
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
          return { txHash: L2_TX, blockNumber: 42 }
        },
      }),
  )
  await expect.poll(() => mine).toBeDefined()
  mine()
  const { record } = await burning

  expect(account.namespace.id).toBe("account-a")
  expect(await visitor.withdrawals.get(record.localId)).toMatchObject({
    l2TxHash: L2_TX,
    blockNumber: 42,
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

it.each([
  [
    "leaves a Sky move's burn a node answers dropped to the chain",
    SKY_MOVE,
    dropped,
    DROPPED,
    "submitting",
  ],
  [
    "leaves a vault move's burn a node answers dropped to the chain",
    VAULT_MOVE,
    dropped,
    DROPPED,
    "submitting",
  ],
  [
    "leaves a withdrawal's burn a node answers dropped to the chain",
    {},
    dropped,
    DROPPED,
    "submitting",
  ],
  ["fails a link's burn a node answers dropped", { source: "paylink" }, dropped, DROPPED, "failed"],
  [
    "fails a backup's burn a node answers dropped",
    { intent: "backup" },
    dropped,
    DROPPED,
    "failed",
  ],
  ["fails a withdrawal's burn whose inclusion reverted", {}, reverted, REVERTED, "failed"],
  [
    "fails a withdrawal's burn the node refused, which never went out",
    {},
    dropped,
    REFUSED,
    "failed",
  ],
  ["fails a move's burn whose inclusion reverted", SKY_MOVE, reverted, REVERTED, "failed"],
  [
    "fails a move's burn the node refused, which never went out",
    SKY_MOVE,
    dropped,
    REFUSED,
    "failed",
  ],
] as const)("a burn sent past its hash %s", async (_case, kind, receipt, thrown, phase) => {
  const node = { getTxReceipt: async () => receipt }
  const session = openTestSession({ auth: {}, wallet: { networkId: "0xnet", node } })
  const expiresAtMs = Date.now() + 3_600_000
  const burning = runOperation(
    session,
    flowCancelled(session.page.platform),
    { operationId: "op-burn", flow: "savings", summary: "25 DAI" },
    (op) =>
      runBurn({
        op,
        session,
        record: { ...seed, ...kind },
        localId: "burn-sent",
        burn: async (_record, onTxHash) => {
          await onTxHash(L2_TX, { expiresAtMs })
          await session.page.prover.turn(async ({ stage }) => {
            stage(ProvingStage.Mining, op.operationId, L2_TX)
          })
          throw thrown
        },
      }),
  )

  if (phase === "submitting") await expect(burning).resolves.not.toHaveProperty("result")
  else await expect(burning).rejects.toBe(thrown)
  expect(await session.withdrawals.get("burn-sent")).toMatchObject({ phase, l2TxHash: L2_TX })
})

// The backup funding saves its burn's hash itself, not through the stamp `burn` is handed.
it.each([
  ["fails the burn", false, "failed"],
  ["leaves a burn that mined while its receipt was read", true, "l2_mined"],
] as const)("a failure of a burn its flow stamped %s", async (_case, mines, phase) => {
  const node = {
    getTxReceipt: async () => {
      const mined = { type: "mined", l2TxHash: L2_TX, blockNumber: 42 } as const
      if (mines) await session.withdrawals.apply("burn-sent", mined)
      return reverted
    },
  }
  const session = openTestSession({ auth: {}, wallet: { networkId: "0xnet", node } })
  const burning = runOperation(
    session,
    flowCancelled(session.page.platform),
    { operationId: "op-burn", flow: "withdraw", summary: "25 DAI" },
    (op) =>
      runBurn({
        op,
        session,
        record: seed,
        localId: "burn-sent",
        burn: async () => {
          await stampWithdrawal(session, "burn-sent", L2_TX)
          await session.page.prover.turn(async ({ stage }) => {
            stage(ProvingStage.Mining, op.operationId, L2_TX)
          })
          throw REVERTED
        },
      }),
  )

  await expect(burning).rejects.toBe(REVERTED)
  expect(await session.withdrawals.get("burn-sent")).toMatchObject({ phase, l2TxHash: L2_TX })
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
          return { txHash: L2_TX, blockNumber: 42 }
        },
        minedFigures: async () => {
          await withdrawals.apply("burn-sent", { type: "mined", l2TxHash: L2_TX, blockNumber: 42 })
          await withdrawals.apply("burn-sent", {
            type: "patch",
            fields: { phase: "awaiting_proven" },
          })
          return undefined
        },
      }),
  )

  expect(result).toMatchObject({ blockNumber: 42 })
  expect(await withdrawals.get("burn-sent")).toMatchObject({ phase: "awaiting_proven" })
})
