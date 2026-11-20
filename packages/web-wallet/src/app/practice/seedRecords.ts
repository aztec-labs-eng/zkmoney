import { PaylinkActionEnum, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  WalletError,
  fundingOf,
  recordOf,
  type PaylinkTransaction,
  type TokenTransaction,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import type { Page } from "../sessionDeps"
import { saveIdentity } from "../../session/account"
import { WebPasskeyIdentityMap } from "../../platform/auth/WebPasskeyIdentityMap"
import { signedInAccount, type Session } from "../../session/session"
import {
  DEMO_COMPLETE_ADDRESS,
  DEMO_CREDENTIAL_ID,
  DEMO_L2_ADDRESS,
  DEMO_L2_TOKEN,
  DEMO_NETWORK_ID,
  DEMO_PASSKEY_PUBKEY_HEX,
} from "./demoFixtures"

export async function seedIdentityRecords(
  page: Page,
  session: Session,
  rpId: string,
  handle: string,
) {
  await new WebPasskeyIdentityMap(page.database, rpId).upsert({
    credentialId: DEMO_CREDENTIAL_ID,
    l2Address: DEMO_L2_ADDRESS,
    pubkey: DEMO_PASSKEY_PUBKEY_HEX,
    isMskRoot: true,
  })
  await signedInAccount(session).apply({
    type: "saved",
    completeAddress: DEMO_COMPLETE_ADDRESS,
    signer: { credentialId: DEMO_CREDENTIAL_ID, pubkey: DEMO_PASSKEY_PUBKEY_HEX },
  })
  await saveIdentity(page, { handle, address: DEMO_L2_ADDRESS, claimedAt: Date.now() })
}

/** The scoped balance record, named, that the balances store reads the home figure from. */
export async function seedBalance(
  session: Session,
  networkType: string,
  balance: bigint,
): Promise<void> {
  // The fixture has no sync: a balance written once the session's balances start is its read.
  void session.balances
  const { balanceStore } = session
  if (!balanceStore) throw new WalletError("wallet.notReady", "the demo seeds an account session")
  const scope = `${networkType}:${DEMO_COMPLETE_ADDRESS}`
  await balanceStore.write(scope, DEMO_L2_TOKEN, balance, undefined, undefined, WALLET_TOKEN_SYMBOL)
}

export async function seedWithdrawals(
  session: Session,
  records: WithdrawalRecord[],
): Promise<void> {
  const store = session.withdrawals
  for (const record of records) await store.create({ ...record, networkId: DEMO_NETWORK_ID })
}

/**
 * Past-dated history, written as the rows themselves so every fixture keeps its own time; a created
 * link's row files its link and keeps its funding transfer.
 */
export async function seedTransactions(session: Session, rows: Transaction[]): Promise<void> {
  const { transfers, paylinks, operations } = session
  for (const tx of rows) {
    const row = { ...tx, networkId: DEMO_NETWORK_ID }
    const link = row as PaylinkTransaction
    if (link.emailPaymentAction === PaylinkActionEnum.PAY && link.payToEmailSecret) {
      await paylinks.put(recordOf({ ...link, payToEmailSecret: link.payToEmailSecret }))
      await transfers.record(fundingOf(row))
    } else if (row.status === "pending" && row.action === "send") {
      // This device's own send is its operation.
      const { token, to = "", toTag } = row as TokenTransaction
      const operationId = row.operationId ?? `demo-${row.txHash}`
      const payload = { networkId: DEMO_NETWORK_ID, token, amountAtomic: String(row.amountAtomic) }
      await operations.begin({ operationId, flow: "send", summary: "" }, row.timestamp)
      await operations.apply(operationId, {
        type: "transfer",
        transfer: { kind: "send", payload: { ...payload, to, toTag } },
      })
      if (row.txHash) await operations.apply(operationId, { type: "sent", txHash: row.txHash })
      operations.release(operationId)
    } else await transfers.record(row)
  }
}
