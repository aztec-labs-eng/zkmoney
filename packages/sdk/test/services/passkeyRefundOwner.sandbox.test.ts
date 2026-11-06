/**
 * The refund owner of a registered two-key account, checked by oxide's own `assertRefundOwner`: the
 * owner carries the account's slots whichever member signs, and a provider over another set is
 * refused as not this account.
 *
 * Run:
 *   pnpm test:sandbox test/services/passkeyRefundOwner.sandbox.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractName } from "@obsidion/contracts"
import { DEFAULT_CONTRACTS } from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { alphaPasskeySet } from "../../src/obsidion/alpha/account/alphaPasskeySet.js"
import { passkeyRefundOwner } from "../../src/services/migration/FrozenRefundMigrationRuntime.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { SoftwareWebauthnKey } from "../utils/wallet/softwareWebauthn.js"

/** The production account class over the sandbox wallet's PXE; a refund is authorized with a P-256 key. */
class PasskeyAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
}

let node: AztecNode
let wallet: PasskeyAccountWallet

beforeAll(async () => {
  const setup = await setupTest()
  node = setup.node
  wallet = new PasskeyAccountWallet(setup.wallet.pxe, node, setup.wallet.networkId, {
    contractService: () => setup.contractService,
  })
}, TIMEOUT)

describe("passkeyRefundOwner", () => {
  it(
    "carries the account's slots for either member, and refuses the same key over another set",
    async () => {
      const a = new SoftwareWebauthnKey()
      const b = new SoftwareWebauthnKey()
      const set = [a.pubkeyHex, b.pubkeyHex]
      const { slots } = await alphaPasskeySet(set)
      const account = await wallet.createObsidionAccount(Fr.random(), a.provider(set))
      await account.register()

      const strings = (fields: readonly Fr[]) => fields.map((f) => f.toString())
      const viaA = await passkeyRefundOwner(wallet, account)
      if (viaA.signer.kind !== "passkey") throw new Error("expected a passkey owner")
      expect(strings(viaA.signer.passkeySet)).toEqual(strings(slots))
      expect(viaA.signer.passkeySigner.publicKey.x.equals(a.pubkeyX)).toBe(true)

      account.setAuthProvider(b.provider(set))
      const viaB = await passkeyRefundOwner(wallet, account)
      if (viaB.signer.kind !== "passkey") throw new Error("expected a passkey owner")
      expect(strings(viaB.signer.passkeySet)).toEqual(strings(slots))
      expect(viaB.signer.passkeySigner.publicKey.x.equals(b.pubkeyX)).toBe(true)

      account.setAuthProvider(a.provider())
      await expect(passkeyRefundOwner(wallet, account)).rejects.toThrow(/preimage hashes to/)
    },
    TIMEOUT,
  )
})
