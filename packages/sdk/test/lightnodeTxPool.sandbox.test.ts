// A node serves a tx by hash from the moment it is sent, as its pool holds it. The light node shows a block before
// its sendTx returns, and Oxide's relayer reads a broadcast's payload by its tx hash: a tx missing in between loses
// the operation for good.
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TokenContract } from "@aztec-labs/noir-contracts.js/Token"
import { TxHash, type Tx } from "@aztec-labs/stdlib/tx"
import { beforeAll, describe, expect, it } from "vitest"
import type { ObsidionWalletTest } from "../src/obsidion/ObsidionWalletTest.js"
import { lightWorld } from "./lightnode/snapshots.js"
import type { World } from "./lightnode/world.js"
import { setupTest, TIMEOUT } from "./utils/index.js"

describe.skipIf(!lightWorld())("light node tx pool", () => {
  const node = () => (lightWorld() as World).node
  let wallet: ObsidionWalletTest
  let from: AztecAddress
  let fee: Awaited<ReturnType<typeof setupTest>>["sponsoredFeePaymentMethod"]
  const deploy = (opts: object) =>
    TokenContract.deploy(wallet, from, "Test", "TST", 18).send({
      from,
      fee: { paymentMethod: fee },
      wait: NO_WAIT,
      ...opts,
    })

  beforeAll(async () => {
    ;({ wallet, sponsoredFeePaymentMethod: fee } = await setupTest())
    from = (
      await wallet.createSchnorrAccount(
        Fr.random(),
        Fr.random(),
        undefined,
        "schnorr_initializerless",
      )
    ).address
  }, TIMEOUT)

  it(
    "serves a tx by hash once its block is visible, before its send returns",
    async () => {
      let sent: string | undefined
      let expirationTimestamp: bigint | undefined
      let served: Promise<Tx | undefined> | undefined
      const off = node().onBlock(() => {
        if (sent && !served) served = node().getTxByHash(TxHash.fromString(sent))
      })
      try {
        await deploy({
          onTxHash: (hash: string, proof: { expirationTimestamp?: bigint }) => {
            sent = hash
            expirationTimestamp = proof.expirationTimestamp
          },
        })
      } finally {
        off()
      }
      expect(served).toBeDefined()
      const tx = await served
      expect(tx).toBeDefined()
      expect(expirationTimestamp).toBe(tx!.data.expirationTimestamp)
    },
    TIMEOUT,
  )

  it(
    "serves a held tx by hash before and after its block",
    async () => {
      node().pauseSequencer()
      const { txHash } = await deploy({})
      expect(await node().getTxByHash(txHash)).toBeDefined()
      await node().resumeSequencer()
      expect((await node().getTxReceipt(txHash)).blockNumber).toBeDefined()
      expect(await node().getTxByHash(txHash)).toBeDefined()
    },
    TIMEOUT,
  )
})
