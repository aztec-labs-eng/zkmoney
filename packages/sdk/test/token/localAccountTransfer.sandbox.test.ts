/**
 * A transfer between two accounts held by one PXE stays discoverable from a PXE that holds only the
 * recipient, as when someone moves their funds to a new account and then signs in to it on another
 * device.
 *
 * Uses the standard Token: its `transfer` delivers the recipient's note with unconstrained onchain
 * delivery, the path whose tagging secret depends on whether PXE treats the send as a self-send.
 *
 * Prerequisites: aztec start --local-network
 */

import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { type AztecNode } from "@aztec-labs/aztec.js/node"
import { type SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { TokenContract } from "@aztec-labs/noir-contracts.js/Token"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { setupTest, TIMEOUT } from "../utils/index.js"

const MINT_AMOUNT = 1000n
const TRANSFER_AMOUNT = 100n

describe("transfer between accounts in one PXE", () => {
  let node: AztecNode
  let senderWallet: ObsidionWalletTest
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  beforeAll(async () => {
    ;({ node, wallet: senderWallet, sponsoredFeePaymentMethod } = await setupTest())
  }, TIMEOUT)

  it(
    "is found by a PXE that holds only the recipient",
    async () => {
      // Fresh accounts, so a handshake an earlier test registered for its pair cannot stand in for the
      // one this transfer has to establish.
      const recipientSecret = Fr.random()
      const recipientSalt = Fr.random()
      const sender = (
        await senderWallet.createSchnorrAccount(
          Fr.random(),
          Fr.random(),
          undefined,
          "schnorr_initializerless",
        )
      ).address
      const recipient = (
        await senderWallet.createSchnorrAccount(
          recipientSecret,
          recipientSalt,
          undefined,
          "schnorr_initializerless",
        )
      ).address
      const fee = { paymentMethod: sponsoredFeePaymentMethod }

      const { contract: token, instance } = await TokenContract.deploy(
        senderWallet,
        sender,
        "Test",
        "TST",
        18,
      ).send({ from: sender, fee })
      await token.methods.mint_to_private(sender, MINT_AMOUNT).send({ from: sender, fee })
      await token.methods.transfer(recipient, TRANSFER_AMOUNT).send({ from: sender, fee })

      const recipientWallet = await ObsidionWalletTest.create(node, {
        dataDirectory: `pxe-${process.env.VITEST_POOL_ID ?? "0"}-${Date.now()}`,
      })
      await recipientWallet.createSchnorrAccount(
        recipientSecret,
        recipientSalt,
        undefined,
        "schnorr_initializerless",
      )
      await recipientWallet.registerContract(instance, TokenContract.artifact)

      const { result } = await TokenContract.at(token.address, recipientWallet)
        .methods.balance_of_private(recipient)
        .simulate({ from: recipient })
      expect(BigInt(result)).toBe(TRANSFER_AMOUNT)
    },
    TIMEOUT,
  )
})
