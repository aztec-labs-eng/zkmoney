// @vitest-environment node
import { describe } from "vitest"
import type { Hex } from "viem"
import {
  DAI,
  DAI_PORTAL,
  fakeAccount,
  fakeEscrowRoutes,
  fakeL1,
  LIMITS,
  RECOVERY_KEYS,
  SKY_HOLDING,
  SALTS,
} from "./fixtures"
import { moveRoutesContract } from "./moveRoutesContract"
import { movesAccountContract } from "./movesAccountContract"

describe("fakeEscrowRoutes keeps the MoveRoutes contract", () => {
  moveRoutesContract({
    l1: () => fakeL1(),
    routes: fakeEscrowRoutes,
    holding: SKY_HOLDING,
    amount: 100n,
    token: { address: DAI, symbol: "DAI", decimals: 18 },
    limits: LIMITS,
    keys: RECOVERY_KEYS,
  })
})

describe("fakeAccount keeps the MovesAccount contract", () => {
  movesAccountContract({
    l1: () => fakeL1(),
    routes: fakeEscrowRoutes,
    account: (l1) => fakeAccount(l1, { [DAI_PORTAL]: 500n }),
    holding: SKY_HOLDING,
    amount: 100n,
    claimable: async () => ({
      inboxIndex: 3n,
      amount: 98n,
      messageKey: `0x${"4d".repeat(32)}` as Hex,
      secret: SALTS.skyEscrow.recipient,
    }),
  })
})
