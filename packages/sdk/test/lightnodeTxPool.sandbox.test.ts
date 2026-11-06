// A node serves a tx by hash from the moment it is sent, as its pool holds it. The light node shows a block before
// its sendTx returns, and Oxide's relayer reads a broadcast's payload by its tx hash: a tx missing in between loses
// the operation for good.
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TokenContract } from "@aztec-labs/noir-contracts.js/Token"
import { describe, expect, it } from "vitest"
import { lightWorld } from "./lightnode/snapshots.js"
import type { World } from "./lightnode/world.js"
import { setupTest, TIMEOUT } from "./utils/index.js"

describe.skipIf(!lightWorld())("light node tx pool", () => {
  it(
    "serves a sent tx by hash before and after its block",
    async () => {
      const { wallet, sponsoredFeePaymentMethod } = await setupTest()
      const node = (lightWorld() as World).node
      const from = (
        await wallet.createSchnorrAccount(
          Fr.random(),
          Fr.random(),
          undefined,
          "schnorr_initializerless",
        )
      ).address
      node.pauseSequencer()
      const { txHash } = await TokenContract.deploy(wallet, from, "Test", "TST", 18).send({
        from,
        fee: { paymentMethod: sponsoredFeePaymentMethod },
        wait: NO_WAIT,
      })
      expect(await node.getTxByHash(txHash)).toBeDefined()
      await node.resumeSequencer()
      expect((await node.getTxReceipt(txHash)).blockNumber).toBeDefined()
      expect(await node.getTxByHash(txHash)).toBeDefined()
    },
    TIMEOUT,
  )
})
