/**
 * A PXE with `maxTaggedLogsPerSync` (the PXE patch in internal-docs/conventions/dependency-patches.md) still
 * finds every note when a contract's sync has more tagged logs than the limit, as on the app's first
 * sync after a sign-in: the sync runs `sync_state` again for each further page of logs.
 *
 * Prerequisites: aztec start --local-network
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { TokenContract } from "@aztec-labs/noir-contracts.js/Token"
import { ContractSyncService } from "@aztec-labs/pxe/server"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { setupTest, TIMEOUT } from "../utils/index.js"

const LIMIT = 2
const TRANSFERS = 5
const TRANSFER_AMOUNT = 10n

describe("maxTaggedLogsPerSync", () => {
  let node: AztecNode
  let senderWallet: ObsidionWalletTest
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  beforeAll(async () => {
    ;({ node, wallet: senderWallet, sponsoredFeePaymentMethod } = await setupTest())
  }, TIMEOUT)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await senderWallet?.stop()
  })

  it(
    "finds every note when a sync has more tagged logs than the limit",
    async () => {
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
      await token.methods
        .mint_to_private(sender, TRANSFER_AMOUNT * BigInt(TRANSFERS))
        .send({ from: sender, fee })
      for (let i = 0; i < TRANSFERS; i++) {
        await token.methods.transfer(recipient, TRANSFER_AMOUNT).send({ from: sender, fee })
      }

      const take = vi.spyOn(ContractSyncService.prototype, "takeTaggedLogs")
      const recipientWallet = await ObsidionWalletTest.create(node, {
        dataDirectory: `pxe-${process.env.VITEST_POOL_ID ?? "0"}-${Date.now()}`,
        maxTaggedLogsPerSync: LIMIT,
      })
      try {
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
        expect(BigInt(result)).toBe(TRANSFER_AMOUNT * BigInt(TRANSFERS))

        const pages = await Promise.all(
          take.mock.calls.flatMap(([, contract, scope], i) =>
            contract.equals(token.address) && scope.equals(recipient)
              ? [take.mock.results[i]!.value as Promise<unknown[]>]
              : [],
          ),
        )
        const sizes = pages.map((page) => page.length)
        expect(Math.max(...sizes)).toBe(LIMIT)
        expect(sizes.reduce((sum, size) => sum + size, 0)).toBeGreaterThanOrEqual(TRANSFERS)
      } finally {
        await recipientWallet.stop()
      }
    },
    TIMEOUT,
  )
})
