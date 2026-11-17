import { createPace } from "@obsidion/core/cadence"
import { memoryStore, passThroughScreener, queries } from "@obsidion/front-core"
import { failureOf } from "../../src/app/failure"
import { openRecipients, type RecipientsDeps } from "../../src/app/recipients"

/** An L1 where every address is unused. */
export const unusedL1 = {
  getTransactionCount: () => Promise.resolve(0),
  getBalance: () => Promise.resolve(0n),
  getCode: () => Promise.resolve(undefined),
} as unknown as RecipientsDeps["l1"]

/** A recipient's checks on a page of its own, which screens no address unless `over` says. */
export const recipientsOf = (over: Partial<RecipientsDeps> = {}) =>
  openRecipients({
    query: queries({ pace: createPace(), visible: memoryStore(true), now: Date.now }),
    screener: passThroughScreener,
    l1: unusedL1,
    l1ChainId: 1,
    ens: null,
    failure: failureOf,
    ...over,
  })
