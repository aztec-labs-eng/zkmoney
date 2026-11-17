// The account's claim of its tag: the claim server reserves the tag, and the registration its
// deposit completes joins the account's records, over front-core's claimWith as the web wallet's
// sign-up runs it.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { registrationFloor } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { RegistrationSchedule } from "@obsidion/core/types"
import {
  buildRetrySignDeps,
  claimWith,
  latestRegistration,
  loadedRegistrations,
  registrationSessionDeps,
  type ChosenTag,
  type ClaimDeps,
  type ClaimTagOutcome,
  type NameClaims,
  type RegistrationAsks,
  type RegistrationBroadcastPayload,
  type RegistrationPage,
  type RegistrationStore,
  type SignupStage,
  type SipaDeposits,
  type Turn,
} from "@obsidion/front-core"
import { AUTH_TYPE, type ObsidionAccount } from "@obsidion/sdk"
import type { RegistrationPorts } from "./broadcasts"

/** A claim of `tag`, by the route the person came to it: a paid tag, their own, costs more. */
export interface TagClaim {
  tag: string
  /** Absent for a tag the claim server already holds for the account, which keeps its terms. */
  route?: ChosenTag["route"]
  /** The grant the claim server drew the tag with, which the claim spends. */
  grantToken?: string
  /** What a registration of each kind is asked to deposit. */
  asks: RegistrationAsks
}

export type ClaimTag = (
  claim: TagClaim,
  onStage: (stage: SignupStage) => void,
) => Promise<ClaimTagOutcome>

export interface ClaimsDeps {
  /** The account's registrations, which the claim files its record in. */
  registrations: RegistrationStore
  nameClaims: NameClaims
  /** The one turn the claim and every detection tick take. */
  turn: Turn
  deposits: SipaDeposits
  /** The claim server and the deployment's registration env. */
  page: RegistrationPage
  networkId: string
  account: ObsidionAccount
  secretKey: Fr
  /** The passkey's key, 64 bytes x‖y hex, which the registration installs on the L1 account. */
  pubkeyHex: string
  /** The passkey's credential id, base64url, which that install names. */
  credentialId: string
  /** Runs the account's broadcasts Task, for an address that just came to owe its broadcast. */
  wakeBroadcasts(): void
}

/**
 * The sign-up's ports for a registration's broadcast, without the registration's resume reads and
 * the rail's sponsor, which the page does not build yet. A rebuild re-signs with no grant, since the
 * claim spent it.
 */
export type ClaimPorts = Omit<RegistrationPorts, "resumeDeps" | "reportSchedule" | "sponsor">

export interface AccountClaims {
  claim: ClaimTag
  ports: ClaimPorts
}

/** A sign-up in the app starts no registration over an earlier one: it refunds or replaces none. */
const reopensNone = async (): Promise<never> => {
  throw new WalletError("invariant", "a sign-up in the app reopens no registration")
}
const NO_RECOVERY: ClaimDeps["recovery"] = {
  assertRefunded: reopensNone,
  assertUnfunded: reopensNone,
  reopen: reopensNone,
}

/** Reports a schedule whose floor the standard deposit this build asks for does not cover. */
export function reportShortAsk(asks: RegistrationAsks, schedule: RegistrationSchedule): void {
  const floor = registrationFloor(schedule)
  if (floor > asks.standard)
    console.error(
      `the standard registration deposit this build asks for (${asks.standard}) does not ` +
        `cover this deployment's floor (${floor}); raise VITE_REGISTRATION_ASK_DEPOSIT_TOTAL`,
    )
}

/**
 * The claim that files a registration in the account's records, and the ports its broadcast is
 * sent through: the claim's payloads, the records, and the account's keys.
 */
export function openClaims(deps: ClaimsDeps): AccountClaims {
  const { registrations, nameClaims, turn, deposits, account } = deps
  /** Each address's payload, until its first broadcast. */
  const payloads = new Map<string, RegistrationBroadcastPayload>()
  const keys = { account, secretKey: deps.secretKey, pubkeyHex: deps.pubkeyHex }
  /** The record the registration reads the passkey's credential id from. */
  const accountRecord = {
    get: async () => ({
      completeAddress: (await account.getCompleteAddress()).toString(),
      signKeyConfig: {
        type: AUTH_TYPE.WEB_AUTHN,
        webauthnData: { credentialId: deps.credentialId, pubkey: deps.pubkeyHex },
      },
    }),
  }
  const claim: ClaimTag = async ({ tag, route, grantToken, asks }, onStage) => {
    const outcome = await claimWith(
      {
        registrations,
        nameClaims,
        recovery: NO_RECOVERY,
        payloads,
        sessionDeps: (stage) =>
          registrationSessionDeps(
            tag,
            keys,
            deps.page,
            deps.networkId,
            {
              registrations,
              sipaDeposits: deposits,
              accountRecord,
              signup: { grantToken: (handle) => (handle === tag ? grantToken : undefined) },
              page: { registrationTurn: turn },
            },
            stage,
          ),
        // The app has no paylink sign-up: no ticket, and no link that pays the deposit.
        redeemTicket: async () => "none",
        withdrawalFee: () =>
          Promise.reject(new WalletError("invariant", "a sign-up in the app carries no link")),
        asks,
        reportShortAsk: (schedule) => reportShortAsk(asks, schedule),
      },
      // An unpaid tag is priced as earned, as the web wallet's sign-up prices it.
      {
        handle: tag,
        keys,
        onStage,
        requireEarnedQuote: route !== undefined && route !== "paid",
        ticket: null,
        ...(route && { route }),
      },
    )
    // An unpaid tag is settled once it is chosen, so its address's broadcast is owed now.
    if (outcome.kind === "pending" && route !== "paid") {
      await registrations.ready
      const record = latestRegistration(registrations.view.get().records, outcome.oxideAccount)
      if (record) {
        await registrations.confirmTag(record.sipaAddress)
        deps.wakeBroadcasts()
      }
    }
    return outcome
  }
  return {
    claim,
    ports: {
      registrationPayloads: payloads,
      registrations,
      records: () => {
        if (registrations.view.get().failed)
          throw new WalletError("wallet.notReady", "registrations could not be read")
        return loadedRegistrations(registrations)
      },
      unlocked: async () => ({
        account,
        signDeps: () =>
          buildRetrySignDeps(undefined, keys, deps.page, deps.networkId, deposits, accountRecord),
      }),
      nameClaims,
    },
  }
}
