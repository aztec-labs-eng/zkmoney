/** A later key's add as the app reads it: the shared screen, worded in the protocol's terms. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { toFailure } from "@obsidion/core/errors"
import type { BackupFundingSplit } from "@obsidion/front-core/headless"
import { addCost } from "@obsidion/wallet-features/backupPasskey/backupCost"
import { failedSheet, type SheetMove } from "@obsidion/wallet-features/backupPasskey/failedSheet"
import { payFigures } from "@obsidion/wallet-features/flows/backupPasskey/addSheets"
import type { EntryBlock } from "@obsidion/wallet-features/backupPasskey/backupPasskeyEntry"
import type { BackupFailure } from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import type {
  BackupScreen,
  Tracked,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import type { EngineDollars } from "../protocol"
import type {
  EngineKeyAdd,
  KeyAddFailure,
  KeyAddHold,
  KeyAddKey,
  KeyAddMove,
} from "../protocol/keyAdd"

/** Whole cents as dollars. */
const cents = (amount: bigint): EngineDollars => ({ atomic: amount.toString(), decimals: 2 })

/** What the add charged as the app shows it: the fee, what does not come back. */
const feeOf = (funding: BackupFundingSplit): EngineDollars => cents(addCost(funding).fee)

/** An amount of Main's token as dollars. */
const dollars = (atomic: bigint): EngineDollars => ({
  atomic: atomic.toString(),
  decimals: DEFAULT_DECIMALS,
})

/** The id a failure's error is reported under, when it is a fault to report. */
export type ReportOf = (error: unknown) => string | undefined

export function failureOf(
  { kind, step, charged, leftover, error }: BackupFailure,
  reportOf?: ReportOf,
): KeyAddFailure {
  const code = error === undefined ? undefined : toFailure(error).code
  const report = error === undefined ? undefined : reportOf?.(error)
  return {
    kind,
    ...(step && { step }),
    charged: charged === "funding",
    ...(leftover && { leftover: true as const }),
    ...(code && { code }),
    ...(report && { report }),
  }
}

/** An open block of the add's conditions; the upgrade's never hold an app that runs none. */
function holdOf(block: EntryBlock): KeyAddHold[] {
  if (block.done) return []
  switch (block.id) {
    case "balance":
      return [{ kind: "balance", need: dollars(block.need), have: dollars(block.have) }]
    case "upgrade":
    case "migration":
      return []
    default:
      return [{ kind: block.id }]
  }
}

/** The tracker's fields every attempt screen shares. */
function tracked(
  screen: Tracked,
  reportOf?: ReportOf,
): Extract<EngineKeyAdd, { screen: "tracker" }> {
  const { progress, paid, savedIn, failure } = screen
  return {
    screen: "tracker",
    step: progress.step,
    ...(paid && { paid: feeOf(paid) }),
    ...(savedIn && { savedIn }),
    ...(progress.rows && {
      rows: progress.rows.map((row) => ({
        kind: row.kind,
        state: row.state,
        ...("count" in row && { count: row.count }),
      })),
    }),
    ...(progress.automatic && { automatic: true }),
    busy: screen.busy,
    checking: screen.checking,
    canCancel: screen.canCancel,
    ...(failure && { failure: failureOf(failure, reportOf) }),
  }
}

/** A failure sheet's button the app has: it offers no place picker, so no `phone`. */
const moveOf = (move: SheetMove | undefined): KeyAddMove | undefined =>
  move === "phone" ? undefined : move

/**
 * The screen `selectBackupScreen` picked, as the app shows it. `phoneKey` while one may be made,
 * `key` names the key a saved attempt adds, and `reportOf` gives a failure its report id.
 */
export function keyAddView(
  screen: BackupScreen,
  phoneKey: boolean,
  key?: KeyAddKey["key"],
  reportOf?: ReportOf,
): EngineKeyAdd {
  const named = key && { key }
  switch (screen.id) {
    case "loading":
      return { screen: "loading" }
    case "unreadable":
      return { screen: "unreadable", read: screen.read }
    case "keys":
      return {
        screen: "keys",
        count: screen.count,
        phoneKey,
        checking: screen.add.kind === "checking" || !!screen.starting,
        busy: screen.busy,
      }
    case "intro":
      return {
        screen: "intro",
        seconds: screen.eta,
        ...(screen.cost && { fee: feeOf(screen.cost.funding) }),
        links: screen.links,
        busy: screen.busy,
      }
    case "place":
      // The app picks the place itself, before the page creates the passkey.
      return { screen: "loading" }
    case "blocked":
      return { screen: "held", holds: screen.blocks.flatMap(holdOf) }
    case "lowBalance":
      return {
        screen: "held",
        holds: [{ kind: "balance", need: dollars(screen.need), have: dollars(screen.have) }],
      }
    case "unavailable":
      return { screen: "held", holds: [{ kind: "route" }] }
    case "firstPasskey":
      return { screen: "held", holds: [{ kind: "firstPasskey" }] }
    case "approve": {
      // The change is signed at `sign`; after it, nothing waits on the person until the funding.
      const { pay } = screen
      const ask = pay ? "fund" : screen.progress.stage === "sign" ? "approve" : undefined
      return {
        ...tracked(screen, reportOf),
        ...named,
        ...(ask && { ask }),
        // The app funds at the standard speed, with no prover's tip.
        ...(pay && { due: cents(payFigures(pay.plan, 0n).cost.fee) }),
        busy: screen.busy || !!screen.sending,
      }
    }
    case "adding":
      return {
        ...tracked(screen, reportOf),
        ...named,
        ...(screen.timing && { left: Math.ceil(screen.timing.leftMs / 1000) }),
        ...(screen.delay && { delay: screen.delay }),
      }
    case "finish":
      return {
        ...tracked(screen, reportOf),
        ...named,
        ...(screen.ask && { ask: screen.ask === "approve" ? "move" : "retry" }),
        ...(screen.delay && { delay: screen.delay }),
        busy: screen.busy || screen.approving,
      }
    case "done":
      return { screen: "done", ...named, ...(screen.paid && { paid: feeOf(screen.paid) }) }
    case "recovery":
      return { screen: "recovery", state: screen.state }
    case "failed": {
      const sheet = failedSheet(screen)
      const primary = moveOf(sheet.primary)
      const secondary = moveOf(sheet.secondary)
      return {
        screen: "failed",
        failure: failureOf(screen.failure, reportOf),
        sheet: sheet.kind,
        ...(primary && { primary }),
        ...(secondary && { secondary }),
        ...named,
        canCancel: screen.canCancel,
        busy: screen.busy,
      }
    }
  }
}
