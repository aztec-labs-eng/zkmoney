/**
 * Whether an account holds a subscription note for THIS RAIL of THIS ClaimFPC: per (instance, rail,
 * account), `has_subscription`, answered by the chain rather than by local state. Notes live in the
 * deployed contract's storage and name their rail, so a redeployed FPC leaves every existing user
 * unsubscribed at once, and riding one rail says nothing about another.
 */
import { WalletError } from "@obsidion/core/errors"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  hasClaimFpcSubscription,
  type ClaimSponsorContext,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { QueryFactory } from "../../engine/runtime/query"

/** One subscription read: it keys by its (account, ClaimFPC, rail), and `read` asks the PXE. */
export interface SubscriptionRead {
  toString(): string
  read(): Promise<boolean>
}

/**
 * Whether each (account, ClaimFPC, rail) holds its subscription. A held one stays known. A missing
 * one is read again next time, unless a subscribe of its key landed since.
 */
export function createSubscriptionChecks(query: QueryFactory) {
  const landed = new Set<string>()
  return {
    held: query<[SubscriptionRead], boolean>("claimFpcSubscription", {
      load: (check) => (landed.has(String(check)) ? Promise.resolve(true) : check.read()),
      stale: (held) => !held,
    }),
    /** A subscribe of `key` landed. */
    landed: (key: string) => void landed.add(key),
  }
}

export type SubscriptionChecks = ReturnType<typeof createSubscriptionChecks>

// One utility call per (account, FPC, rail), not per transaction. Keying on the FPC address is what
// makes a redeploy re-ask instead of trusting an answer about a contract that no longer serves us;
// keying on the rail is what keeps one rail's answer from standing in for another's.
export const subscriptionKey = (
  account: Pick<ObsidionAccount, "getAddress">,
  fpcAddress: AztecAddress,
  railId: number,
) => `${account.getAddress().toString()}|${fpcAddress.toString()}|${railId}`

/** What a subscription read takes: the session's checks, and the wallet whose PXE answers them. */
export interface SubscriptionDeps {
  subscriptionChecks: Pick<SubscriptionChecks, "held">
  wallet: ObsidionWallet
}

type RegisteredInstance = Pick<ClaimSponsorContext, "fpcAddress" | "fpcArtifact" | "railId">

/** Whether `account` holds the rail's note on the registered instance `sponsor` names. */
export async function holdsSubscription(
  deps: SubscriptionDeps,
  sponsor: RegisteredInstance,
  account: ObsidionAccount,
): Promise<boolean> {
  const key = subscriptionKey(account, sponsor.fpcAddress, sponsor.railId)
  const check = { toString: () => key, read: () => readSubscription(deps.wallet, sponsor, account) }
  return deps.subscriptionChecks.held(check).read()
}

/**
 * `has_subscription` for one account. A failed read throws, because neither answer is safe to
 * guess: "unsubscribed" subscribes again, which replays the rail's one-per-identity nullifier and,
 * after a rotation, fails the identity check because the L1 record names the two-key account;
 * "subscribed" rides a note the FPC may not hold.
 */
async function readSubscription(
  wallet: ObsidionWallet,
  sponsor: RegisteredInstance,
  account: ObsidionAccount,
): Promise<boolean> {
  try {
    return await hasClaimFpcSubscription(
      wallet,
      sponsor.fpcAddress,
      sponsor.fpcArtifact,
      account.getAddress(),
      sponsor.railId,
    )
  } catch (cause) {
    throw new WalletError("sponsorship.unconfirmed", undefined, { cause })
  }
}

/** The payer and the acting account of a sponsored batch; one account when the wallet never rotated. */
export interface SponsorAccounts {
  payer: ObsidionAccount
  acting: ObsidionAccount
}

const sameAccount = (a: ObsidionAccount, b: ObsidionAccount) =>
  a.getAddress().toString() === b.getAddress().toString()

/**
 * Which of the batch's accounts holds the rail's note on the instance: the payer, else the acting
 * account, else none. A payer whose note is gone on the instance is not subscribed on behalf of the
 * acting account; the acting account subscribes itself.
 */
export async function subscribedPayer(
  deps: SubscriptionDeps,
  sponsor: RegisteredInstance,
  { payer, acting }: SponsorAccounts,
): Promise<ObsidionAccount | undefined> {
  if (await holdsSubscription(deps, sponsor, payer)) return payer
  if (sameAccount(payer, acting)) return undefined
  return (await holdsSubscription(deps, sponsor, acting)) ? acting : undefined
}

/** The context with `holder` as its payer; unchanged when the acting account pays itself. */
export const withPayer = (
  sponsor: ClaimSponsorContext,
  holder: ObsidionAccount,
  acting: ObsidionAccount,
): ClaimSponsorContext =>
  sameAccount(holder, acting) ? sponsor : { ...sponsor, payer: holder.getAddress() }
