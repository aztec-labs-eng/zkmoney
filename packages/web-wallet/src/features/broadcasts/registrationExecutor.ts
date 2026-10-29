/**
 * Builds a registration's broadcast for the ledger, and for the ticket claim that sends it: the
 * session's own payload while its claim is live, else a rebuild once the wallet is unlocked.
 */
import {
  BROADCAST_WAIT_MS,
  BroadcastDeferred,
  WalletError,
  isTerminalRegistrationPhase,
  rebuildRegistrationBroadcast,
  recordRegistrationBroadcastSent,
  type BroadcastExecutor,
  type BroadcastJob,
  type PendingRegistrationRecord,
  type RegistrationBroadcastPayload,
} from "@obsidion/front-core"
import { ContractService, type ObsidionAccount, type ObsidionWallet } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { buildRetrySignDeps } from "../onboarding/oxideOnboarding"
import { registrationBroadcastSeen, unlockedSessionKeys } from "../onboarding/registrationResume"
import { rememberReissuedClaim } from "../onboarding/registrationTerms"
import { buildWebDetectionDeps, getPendingStore } from "../onboarding/webRegistration"
import { createWebRegistrationBroadcaster } from "../onboarding/webRegistrationBroadcast"
import { session } from "../../platform/session"

/** When the sweep stops accepting the payload: its claim's deadline, or its signed terms' if sooner. */
export function payloadDeadlineMs(payload: RegistrationBroadcastPayload): number {
  const claim = payload.domainAuth.deadline
  const terms = payload.signedTerms.deadline
  return Number(terms > 0n && terms < claim ? terms : claim) * 1000
}

/** Payloads a session just signed, so the first attempt needs no re-sign. Gone on reload. */
export const freshPayloads = new Map<string, RegistrationBroadcastPayload>()

/** The session's payload, kept for when a sheet shows the address and owes its broadcast. */
export function rememberRegistrationPayload(
  sipaAddress: string,
  payload: RegistrationBroadcastPayload,
): void {
  freshPayloads.set(sipaAddress.toLowerCase(), payload)
}

/**
 * Owe a registration's broadcast. `payload` is the session's own, so the first attempt reuses it;
 * `now` drops a backoff, for the user's own retry.
 */
export async function oweRegistrationBroadcast(
  record: Pick<PendingRegistrationRecord, "account" | "sipaAddress">,
  opts: { payload?: RegistrationBroadcastPayload; now?: boolean } = {},
): Promise<void> {
  const address = record.sipaAddress.toLowerCase()
  if (opts.payload) freshPayloads.set(address, opts.payload)
  const { sipaDeposits, tasks, wake } = session()
  await sipaDeposits.oweBroadcast(address, {
    kind: "registration",
    source: { type: "registration", account: record.account },
  })
  if (opts.now) await sipaDeposits.apply(address, { type: "broadcastRetry" })
  void wake(tasks.sipaBroadcasts)
}

/** The broadcast for a record whose session payload is gone: re-derived and re-signed. */
async function rebuild(
  config: WebWalletConfig,
  networkId: string,
  record: PendingRegistrationRecord,
  keys: NonNullable<Awaited<ReturnType<typeof unlockedSessionKeys>>>,
): Promise<RegistrationBroadcastPayload> {
  const signDeps = await buildRetrySignDeps(record.tag, keys, config, networkId)
  const { accountService } = signDeps
  const result = await rebuildRegistrationBroadcast(await buildWebDetectionDeps(config), record, {
    ...signDeps,
    accountService: {
      // A re-issued claim carries a new hold, and the stored terms follow it.
      signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
        const claim = await accountService.signDomain(...args)
        rememberReissuedClaim(record, claim)
        return claim
      },
    },
  })
  if (result.kind === "payload") return result.payload
  if (result.kind === "wait") throw new BroadcastDeferred(Date.now() + result.ms)
  throw new WalletError("deposit.addressRetired", result.kind)
}

/**
 * What publishes a registration's address, and the unlocked account that sends it: the session's
 * own payload while its claim and terms hold, else one rebuilt and re-signed. Throws
 * `BroadcastDeferred` while the wallet is locked or the rebuild must wait, and `BroadcastAbandoned`
 * when nothing is left to publish.
 */
export async function registrationBroadcastPayload(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
  record: PendingRegistrationRecord,
): Promise<{ payload: RegistrationBroadcastPayload; account: ObsidionAccount }> {
  if (isTerminalRegistrationPhase(record.phase))
    throw new WalletError("deposit.addressRetired", "registration ended")
  if (record.replaced?.broadcastSpent)
    throw new WalletError("deposit.addressRetired", "registration broadcast spent")
  const keys = await unlockedSessionKeys(wallet)
  const owned =
    keys?.account.getAddress().toString().toLowerCase() === record.l2Address.toLowerCase()
  if (!keys || !owned) throw new BroadcastDeferred(Date.now() + BROADCAST_WAIT_MS, "unlock")
  // A cached payload whose claim or signed terms have lapsed would be refused at the sweep.
  const cached = freshPayloads.get(record.sipaAddress.toLowerCase())
  const fresh =
    cached && payloadDeadlineMs(cached) > Date.now() + BROADCAST_WAIT_MS ? cached : undefined
  return {
    payload: fresh ?? (await rebuild(config, wallet.networkId, record, keys)),
    account: keys.account,
  }
}

export function registrationExecutor(
  wallet: ObsidionWallet,
  config: WebWalletConfig,
): BroadcastExecutor {
  const recordOf = (job: BroadcastJob) =>
    job.source.type === "registration" ? getPendingStore().get(job.source.account) : null

  return {
    landed: async (job) => {
      const record = recordOf(job)
      if (!record) return false
      return registrationBroadcastSeen(
        { ...record, sipaAddress: job.address },
        config,
        wallet,
        job.republishSince,
      )
    },
    send: async (job, attempt) => {
      const record = recordOf(job)
      if (!record) throw new WalletError("deposit.addressRetired", "registration ended")
      // An address the registration moved off (a refund at the earned price) is recovered, not
      // swept, and a predecessor that spent the rail left nothing to publish.
      if (record.sipaAddress.toLowerCase() !== job.address)
        throw new WalletError("deposit.addressRetired", "registration moved")
      const { payload, account } = await registrationBroadcastPayload(wallet, config, record)
      const broadcast = createWebRegistrationBroadcaster({
        wallet,
        account,
        contractService: ContractService.getInstance(),
        config,
        handle: record.tag,
      })
      const txHash = await broadcast(payload, attempt)
      freshPayloads.delete(job.address)
      await recordRegistrationBroadcastSent(getPendingStore(), record.account, job.address)
      return txHash
    },
    // A broadcast found on chain, e.g. one an earlier page sent before it could stamp the record.
    onLanded: async (job) => {
      freshPayloads.delete(job.address)
      if (job.source.type !== "registration") return
      const record = getPendingStore().get(job.source.account)
      if (record && !record.broadcast)
        await recordRegistrationBroadcastSent(getPendingStore(), record.account, job.address)
    },
  }
}
