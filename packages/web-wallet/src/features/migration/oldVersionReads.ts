/**
 * The upgrade check's remote reads past its probe: what each old version holds and moves, and
 * whether the account's record still needs its update. Each load waits for the services it needs.
 */
import type { QueryFactory, Service } from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  TokenService,
  type MigrationSourceQuote,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { Session } from "../../session/session"
import type { createWebMetadataMigration } from "./createWebMetadataMigration"
import type { OldHoldings } from "./oldVersionBalance"

/** An old version to read, and where it moves. */
export interface OldVersionAsk {
  /** The account's name: its registration addresses are found from it. */
  handle: string | undefined
  source: OxideEnvTuple
  destination: OxideEnvTuple
  /** The pinned deployment. */
  current: OxideEnvTuple
  /** A frozen source moves only funds, through its destination's migration executor. */
  recoveryOnly: boolean
  /** It holds funds to quote, beside its holdings. */
  quoting: boolean
}

export interface OldVersionRead {
  /** What it holds; undefined when its source can't say. */
  held?: OldHoldings
  /** Its holdings or its quote could not be read. */
  unread: boolean
  quote?: MigrationSourceQuote
  quoteFailed: boolean
}

type Migration = Awaited<ReturnType<typeof createWebMetadataMigration>>

/** Builds a read's migration: `createWebMetadataMigration` in the app. */
export type OldVersionMigration = (
  params: Parameters<typeof createWebMetadataMigration>[0],
) => Promise<{
  holdings: Migration["holdings"]
  service: Pick<Migration["service"], "quote" | "needsMigration" | "consentApprovals">
}>

type Own = Parameters<typeof createWebMetadataMigration>[0]["own"] &
  Pick<Session, "auth" | "sipaDeposits" | "wallet" | "contractService"> & {
    account: Service<ObsidionAccount>
    token: Service<TokenService>
  }

/** The destination's token service: the wallet's own for the pinned deployment. */
export async function destinationTokenService(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  destination: OxideEnvTuple,
  current: OxideEnvTuple,
  tokenService: TokenService,
): Promise<TokenService> {
  if (destination === current) return tokenService
  return TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(destination.l2Token))
}

export function oldVersionReads(query: QueryFactory, own: Own, migrate: OldVersionMigration) {
  const services = (signal: AbortSignal) =>
    Promise.all([
      own.wallet.ready(signal),
      own.account.ready(signal),
      own.contractService.ready(signal),
      own.token.ready(signal),
    ])
  /** The record update's run: this version is both its source and its destination. */
  const registration = async (
    handle: string | undefined,
    current: OxideEnvTuple,
    signal: AbortSignal,
  ) => {
    const [wallet, account, contractService, token] = await services(signal)
    const migration = await migrate({
      wallet,
      account,
      deposits: own.sipaDeposits,
      auth: own.auth,
      own,
      handle,
      contractService,
      toTokenService: token,
      historic: current,
      current,
    })
    signal.throwIfAborted()
    return migration
  }
  return {
    /** What an old version holds, and what a run moves of the funds it holds. */
    quote: query<[OldVersionAsk], OldVersionRead>("oldVersionQuote", {
      load: async (ask, signal) => {
        const [wallet, account, contractService, token] = await services(signal)
        let held: OldHoldings | undefined
        const migration = await migrate({
          wallet,
          account,
          deposits: own.sipaDeposits,
          auth: own.auth,
          own,
          handle: ask.handle,
          contractService,
          toTokenService: await destinationTokenService(
            wallet,
            account,
            ask.destination,
            ask.current,
            token,
          ),
          historic: ask.source,
          current: ask.destination,
          ...(ask.recoveryOnly ? { recoveryOnly: true } : {}),
          holdings: (read) => void (held = read),
        })
        signal.throwIfAborted()
        const unread = !(await migration.holdings())
        if (!ask.quoting) return { held, unread, quoteFailed: false }
        signal.throwIfAborted()
        try {
          return { held, unread, quote: await migration.service.quote(), quoteFailed: false }
        } catch (error) {
          console.warn(`[migration] quote failed for ${ask.source.portal}:`, error)
          return { held, unread: true, quoteFailed: true }
        }
      },
    }),
    /** Whether the account's record still needs its update. */
    registration: query<[string | undefined, OxideEnvTuple], boolean>("registrationNeeded", {
      load: async (handle, current, signal) =>
        (await registration(handle, current, signal)).service.needsMigration(),
    }),
    /** The approvals the record update asks for, which the sheet shows; read again per check. */
    approvals: query<[string | undefined, OxideEnvTuple, number], number>("registrationApprovals", {
      load: async (handle, current, _check, signal) =>
        (await registration(handle, current, signal)).service.consentApprovals(),
    }),
  }
}
