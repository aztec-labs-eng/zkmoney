// The account's claim of its tag: the claim server reserves the tag, and the registration its
// deposit completes joins the account's records, over front-core's claimWith as the web wallet's
// sign-up runs it.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { registrationFloor } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  claimWith,
  createNameClaims,
  createRegistrations,
  createTurn,
  latestRegistration,
  registrationSessionDeps,
  type ChosenTag,
  type ClaimDeps,
  type ClaimTagOutcome,
  type Database,
  type RegistrationAsks,
  type RegistrationBroadcastPayload,
  type RegistrationPage,
  type SignupStage,
  type SipaDeposits,
} from "@obsidion/front-core"
import { AUTH_TYPE, type ObsidionAccount } from "@obsidion/sdk"

/** A claim of `tag`, by the route the person came to it: a paid tag, their own, costs more. */
export interface TagClaim {
  tag: string
  route: ChosenTag["route"]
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
  /** The account's records. */
  db: Database
  /** The page's records, where an older build kept what the registrations migrate. */
  legacy: Database
  deposits: SipaDeposits
  now: () => number
  /** The claim server and the deployment's registration env. */
  page: RegistrationPage
  networkId: string
  account: ObsidionAccount
  secretKey: Fr
  /** The passkey's key, 64 bytes x‖y hex, which the registration installs on the L1 account. */
  pubkeyHex: string
  /** The passkey's credential id, base64url, which that install names. */
  credentialId: string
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

/** The account's registration records, and the claim that files one. */
export function openClaims(deps: ClaimsDeps): ClaimTag {
  const { db, deposits, now, account } = deps
  const registrations = createRegistrations({
    db,
    legacy: deps.legacy,
    deposits,
    account: true,
    now,
  })
  const nameClaims = createNameClaims({ db })
  /** Each address's payload, until its first broadcast. */
  const payloads = new Map<string, RegistrationBroadcastPayload>()
  const turn = createTurn()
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
  return async ({ tag, route, grantToken, asks }, onStage) => {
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
        reportShortAsk(schedule) {
          const floor = registrationFloor(schedule)
          if (floor > asks.standard)
            console.error(
              `the standard registration deposit this build asks for (${asks.standard}) does not ` +
                `cover this deployment's floor (${floor}); raise VITE_REGISTRATION_ASK_DEPOSIT_TOTAL`,
            )
        },
      },
      // An unpaid tag is priced as earned, as the web wallet's sign-up prices it.
      { handle: tag, keys, onStage, requireEarnedQuote: route !== "paid", ticket: null, route },
    )
    // An unpaid tag is settled once it is chosen, so its address's broadcast is owed now.
    if (outcome.kind === "pending" && route !== "paid") {
      await registrations.ready
      const record = latestRegistration(registrations.view.get().records, outcome.oxideAccount)
      if (record) await registrations.confirmTag(record.sipaAddress)
    }
    return outcome
  }
}
