import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  WalletError,
  broadcastSettled,
  rotationDepositOrigin,
  type BackupRotationRecord,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import type { PersistedRotation } from "@obsidion/sdk"
import type { SipaGeneration } from "@obsidion/core/types"
import type { Address } from "viem"
import { oweRotationBroadcast, type RotationSession } from "../broadcasts/rotationBroadcastExecutor"

/** The session's stores a rotation's deposit address is written to, and the page's clock. */
type PublishSession = RotationSession & { page: Pick<Session["page"], "now"> }

export interface RotationDepositInput {
  session: PublishSession
  record: BackupRotationRecord
  l1ChainId: number
  /** The wallet's network, stamped on the deposit record. */
  networkId: string
  token: Address
  /** The deployment's SIPA sets, the current one first. */
  generations: readonly SipaGeneration[]
  /** The factory that predicts the account from its bootstrap key. */
  accountFactory: Address
}

/**
 * Writes the deposit address's rail record with the origin its recovery needs
 * (`rotationDepositOrigin`); the rail record keeps the salt. A record written without the origin
 * gains it, even after the attempt dropped its own salt.
 */
export async function seedRotationDeposit(input: RotationDepositInput): Promise<SipaDeposit> {
  const { plan, rotation } = input.record
  if (!rotation) throw new WalletError("invariant", "nothing signed to publish")
  const origin = rotationDepositOrigin(rotation, input)
  const sipa = rotation.sipa
  const deposits = input.session.sipaDeposits
  const existing = await deposits.get(sipa)
  if (existing?.origin) return existing
  if (existing) {
    const event = {
      type: "rotationSeeded",
      fields: { ...existing, networkId: input.networkId, origin },
    } as const
    return (await deposits.apply(sipa, event)) ?? existing
  }
  if (!plan || !rotation.sharedSecretSalt)
    throw new WalletError("invariant", "nothing signed to publish")
  const fields = {
    sipaAddress: sipa,
    phase: "broadcast" as const,
    origin,
    recipientL2Address: plan.address,
    messageSecret: rotation.sharedSecretSalt,
    recipientHash: rotation.intent.recipientCommitment,
    recoveryAddress: "",
    l1ChainId: input.l1ChainId,
    networkId: input.networkId,
    amountAtomic: "0",
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    startTime: input.session.page.now(),
    tokenAddress: input.token,
    intent: "add-passkey" as const,
  }
  return (await deposits.apply(sipa, { type: "rotationSeeded", fields })) ?? fields
}

/**
 * Publishes a rotation's deposit address: the rail's record for it, then its broadcast on the
 * ledger. Resolves once the broadcast landed, through however many attempts: the funding goes out
 * only after it. Rejects once the ledger drops the job.
 */
export async function publishRotationAddress(
  input: RotationDepositInput & { owner: Address; rotation: PersistedRotation },
): Promise<void> {
  const sipa = input.rotation.sipa
  await seedRotationDeposit(input)
  await oweRotationBroadcast(input.session, input.owner, sipa)
  const { sipaDeposits } = input.session
  while (!(await broadcastSettled(sipaDeposits.view, sipa))) {
    if (!(await sipaDeposits.get(sipa))?.broadcast)
      throw new WalletError("deposit.addressUnpublished")
  }
}

/**
 * Sends the funded address's landed broadcast again, with its sweep, or owes a fresh one when the
 * ledger lost the job. One sent since the funding repeats only when `again`.
 */
export async function republishRotationAddress(
  session: PublishSession,
  owner: Address,
  record: BackupRotationRecord,
  sinceBlock: () => Promise<number>,
  again: boolean,
): Promise<boolean> {
  const sipa = record.rotation?.sipa.toLowerCase()
  if (!sipa) return false
  const { sipaDeposits, tasks, wake } = session
  const at = session.page.now()
  const job = (await sipaDeposits.get(sipa))?.broadcast
  if (!job) {
    await oweRotationBroadcast(session, owner, sipa, { since: await sinceBlock(), at })
    return true
  }
  if (job.state !== "landed" || (!again && job.fundedAt !== undefined)) return false
  const reopened = await sipaDeposits.apply(sipa, {
    type: "broadcastRepublish",
    sinceBlock: await sinceBlock(),
    at,
  })
  void wake(tasks.sipaBroadcasts)
  return !!reopened
}
