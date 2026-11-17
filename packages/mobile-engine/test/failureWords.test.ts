import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { ErrorCode } from "@obsidion/core/errors"
import { errorWords } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"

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
  | "sponsorship.feesTooHigh"
  | "sponsorship.allowanceExhausted"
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
  // Declared by #4073 and raised by ZKT-239's mobile stack; they take catalog words through #4071.
  | "sponsorship.registrationPending"
  | "account.rotated"

/** Every code the engine can surface has catalog words or is named in `Generic`. */
export type Unworded = None<Exclude<ErrorCode, Worded | Generic>>
/** A code that gains catalog words leaves `Generic`. */
export type WordedGeneric = None<Extract<Generic, Worded>>

const SRC = join(import.meta.dirname, "../src")
const raises = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts"))
  .flatMap((file) => [
    ...readFileSync(join(SRC, file), "utf8").matchAll(/new WalletError\(\s*(?:"([\w.]+)")?/g),
  ])
  .map(([, code]) => code)
/** Each code the page's own code raises, and `unknown`, which a failure that is no `WalletError` takes. */
const codes = [...new Set([...raises, "unknown"])]

describe("the page's failure words", () => {
  it("reads each code the page raises from its source", () => {
    expect(raises.length).toBeGreaterThan(0)
    expect(codes).not.toContain(undefined)
  })

  it.each(codes)("come from the error catalog for %s", (code) => {
    expect(errorWords).toHaveProperty([code!])
  })
})
