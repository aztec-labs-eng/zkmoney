// @vitest-environment node
import { describe } from "vitest"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { executorRoutes } from "../../../src/core/services/moves/executorRoutes"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  DAI_PORTAL,
  FEED,
  fakeAccount,
  fakeL1,
  frontAccount,
  VAULT_HOLDING,
  VAULT_PORTAL,
} from "./fixtures"
import { NONCE } from "./moveRoutesContract"
import { movesAccountContract } from "./movesAccountContract"

const BURNED_AT_MS = 1_700_000_123_000

describe("frontAccount keeps the MovesAccount contract", () => {
  const amount = 1_000n * 10n ** 18n
  movesAccountContract({
    l1: () => fakeL1(),
    routes: (l1) => executorRoutes({ l1: l1.client, eth: { feed: FEED } }),
    account: (l1) => {
      const now = () => BURNED_AT_MS
      const withdrawals = createWithdrawals({ db: openDatabase(memoryBackend()), now })
      return frontAccount(fakeAccount(l1, { [DAI_PORTAL]: 2n * amount }, now), withdrawals, now)
    },
    holding: VAULT_HOLDING,
    amount,
    claimable: async (l1, account) => {
      const secret = account.salts({ nonce: NONCE }).recipient
      const made = await l1.deposit(VAULT_PORTAL, l1.commitment(secret, account.address), 98n)
      return { ...made.deposit, secret }
    },
    burnedAt: async () => BURNED_AT_MS,
    unindex: async (l1, txHash) => {
      l1.unread.add(txHash)
      return async () => void l1.unread.delete(txHash)
    },
    withhold: async (l1, messageKey) => {
      l1.inTransit.add(messageKey)
      return async () => void l1.inTransit.delete(messageKey)
    },
    unprove: async (l1, txHash) => {
      l1.unproven.add(txHash)
      return async () => void l1.unproven.delete(txHash)
    },
  })
})

describe("fakeAccount keeps the MovesAccount contract", () => {
  const amount = 1_000n * 10n ** 18n
  movesAccountContract({
    l1: () => fakeL1(),
    routes: (l1) => executorRoutes({ l1: l1.client, eth: { feed: FEED } }),
    account: (l1) => fakeAccount(l1, { [DAI_PORTAL]: 2n * amount }, () => BURNED_AT_MS),
    holding: VAULT_HOLDING,
    amount,
    claimable: async (l1, account) => {
      const secret = account.salts({ nonce: NONCE }).recipient
      const made = await l1.deposit(VAULT_PORTAL, l1.commitment(secret, account.address), 98n)
      return { ...made.deposit, secret }
    },
    burnedAt: async () => BURNED_AT_MS,
    unindex: async (l1, txHash) => {
      l1.unread.add(txHash)
      return async () => void l1.unread.delete(txHash)
    },
    withhold: async (l1, messageKey) => {
      l1.inTransit.add(messageKey)
      return async () => void l1.inTransit.delete(messageKey)
    },
    unprove: async (l1, txHash) => {
      l1.unproven.add(txHash)
      return async () => void l1.unproven.delete(txHash)
    },
  })
})
