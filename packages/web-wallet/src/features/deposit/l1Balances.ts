import { heldPoll, type ReadonlyStore } from "@obsidion/front-core"
import type { Address } from "viem"
import type { PageFacts } from "../../session/pageChain"
import { readL1DepositTokenBalance } from "./l1DepositTokenBalance"

/** Funds can arrive from another tab or app, such as a faucet mint, while the form is open. */
const L1_BALANCE_REFRESH_MS = 15_000

/** The connected wallet's L1 balance, read again while a form shows it. */
export const l1Balances = (page: PageFacts, readBalance = readL1DepositTokenBalance) =>
  heldPoll("l1Balance", {
    key: ({ account, token }: { account: Address; token?: Address }) =>
      `${account}:${token ?? ""}`.toLowerCase(),
    every: L1_BALANCE_REFRESH_MS,
    read: ({ account, token }) => readBalance(account, token, page),
  })

/** Reads the balance again when the page regains focus, as after funding it in another app. */
export const refreshOnFocus = (focused: ReadonlyStore<boolean>, balances: { refresh(): void }) =>
  focused.subscribe(() => focused.get() && balances.refresh())
