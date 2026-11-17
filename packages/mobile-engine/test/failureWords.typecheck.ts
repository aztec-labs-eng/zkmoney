import type { ErrorCode } from "@obsidion/core/errors"
import type { errorWords } from "@obsidion/front-core"

// `pnpm typecheck` runs this check; it has no run-time cases.

/** Compiles only when `T` is empty; tsc's error names the codes in it. */
type None<T extends never> = T

type Worded = keyof typeof errorWords
/** Codes that show the catalog's generic words on the phone. */
type Generic =
  // Worded by their own surface: WDR.21 on the phone, and front-core's `failureReason` per row.
  | "tx.interrupted"
  | "withdrawal.interrupted"
  | "withdrawal.reorged"
  | "withdrawal.dropped"
  | "withdrawal.inactiveTab"
  | "withdrawal.failed"
  // Worded by the app's ContactScreen.
  | "contact.duplicate"
  | "contact.nameTaken"
  // Read and infrastructure faults: the generic words on purpose.
  | "balance.unread"
  | "refund.unchecked"
  | "price.unavailable"
  | "name.statusUnread"
  | "paylink.voucherUnread"
  | "holding.rateUnread"
  | "savings.feeUnsettled"
  | "backupPasskey.changeMismatch"
  | "timeout"
  // Savings configuration faults: the generic words on purpose.
  | "holding.missingRole"
  | "holding.unknownBridge"
  | "holding.unusableAddress"
  | "holding.unsupported"
  | "holding.noExecutor"
  | "holding.duplicateExecutor"
  | "move.noVaultSwap"
  | "move.routeTooLong"
  // Declared in core, raised by no code yet: #4073 declares them, ZKT-239's mobile stack raises
  // them, and they take catalog words through #4071.
  | "sponsorship.registrationPending"
  | "account.rotated"

/** Every code the engine can surface has catalog words or is named in `Generic`. */
export type Unworded = None<Exclude<ErrorCode, Worded | Generic>>
/** A code that gains catalog words leaves `Generic`. */
export type WordedGeneric = None<Extract<Generic, Worded>>
