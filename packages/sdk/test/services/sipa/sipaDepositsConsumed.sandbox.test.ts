/**
 * The consumed-deposit lookup against the real token contract: a deposit an Obsidion account spent
 * reads as consumed under the hiding key the wallet passes, and an unspent one does not.
 *
 * Run:
 *   pnpm test:sandbox test/services/sipa/sipaDepositsConsumed.sandbox.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { FrozenDepositDescriptor } from "@obsidion/core/types"
import type { Hex } from "viem"
import {
  readSipaDepositsConsumed,
  sipaNullifierHidingKey,
} from "../../../src/services/sipa/sipaClaim.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT } from "../../utils/index.js"
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../utils/oxide/oxideTokenSandbox.js"

let sandbox: OxideTokenSandbox
let user: ObsidionAccount
let deposit: FrozenDepositDescriptor

/** The lookup as the wallet's SIPA rail runs it, under the key the rail takes. */
const consumed = async () =>
  readSipaDepositsConsumed(
    sandbox.node,
    {
      l2Token: sandbox.tokenContract.address,
      masterNullifierHidingKey: await sipaNullifierHidingKey(user),
    },
    [deposit.messageKey as Hex],
  )

beforeAll(async () => {
  sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1" })
  const provider = new EcdsaK256AlphaAuthProvider(
    new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
  )
  user = await sandbox.wallet.createObsidionAccount(Fr.random(), provider)
  deposit = await sandbox.fundPrivateBalance({ amount: 40n, recipient: user.getAddress() })
}, TIMEOUT)

afterAll(async () => {
  await sandbox?.wallet.stop?.()
})

describe("readSipaDepositsConsumed", () => {
  it(
    "reads a stored deposit as unspent, and as consumed once the account's spend consumes it",
    async () => {
      expect(await consumed()).toEqual([false])

      const sent = await sandbox.tokenService.sendToken(sandbox.accounts[1]!.getAddress(), "15", {
        userAccount: user,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
      })
      await sent.txPromise

      expect(await consumed()).toEqual([true])
    },
    TIMEOUT,
  )
})
