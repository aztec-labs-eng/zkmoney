import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { deployTestToken, setupTest, TIMEOUT } from "../utils"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { AztecAddressLike, FieldLike, OptionLike } from "@aztec/aztec.js/abi"
import { TransferEvent, ObsidionTokenContract } from "@obsidion/contracts"
import { BlockNumber } from "@aztec/aztec.js/fields"

describe("ObsidionToken transfer events", () => {
  let wallet: ObsidionWalletTest
  let alice: BaseAccount
  let bob: BaseAccount
  let tokenContract: Awaited<ReturnType<typeof deployTestToken>>["contract"]

  const initialBalance = 100n
  const transferAmount = 25n

  const balanceOf = async (account: BaseAccount) => {
    const simulation = await tokenContract.methods
      .balance_of_private(account.getAddress())
      .simulate({ from: account.getAddress() })
    return simulation.result as bigint
  }

  interface OffchainMessage {
    ciphertext: FieldLike[]
    recipient: AztecAddressLike
    tx_hash: OptionLike<FieldLike>
    anchor_block_timestamp: bigint
  }

  beforeAll(async () => {
    const setup = await setupTest(false)
    wallet = setup.wallet
    alice = setup.accounts[0]
    bob = setup.accounts[1]

    const token = await deployTestToken(
      wallet,
      alice.getAddress(),
      alice.getAddress(),
      alice.getAddress(),
      initialBalance,
    )
    tokenContract = token.contract
  }, TIMEOUT)

  it(
    "emits an offchain transfer event for a direct private transfer from Alice to Bob",
    async () => {
      const aliceBalanceBefore = await balanceOf(alice)
      const bobBalanceBefore = await balanceOf(bob)

      const transfer = tokenContract.methods.transfer_private_to_private(
        alice.getAddress(),
        bob.getAddress(),
        transferAmount,
        0,
      )
      const simulate = await transfer.simulate({ from: alice.getAddress() })

      expect(simulate.offchainMessages[0].recipient).toStrictEqual(bob.getAddress())
      expect(simulate.offchainMessages[0].contractAddress).toStrictEqual(tokenContract.address)
      expect(simulate.offchainMessages[0].anchorBlockTimestamp).toBeTypeOf("bigint")

      const send = await transfer.send({ from: alice.getAddress() })

      const aliceBalanceAfter = await balanceOf(alice)
      const bobBalanceAfter = await balanceOf(bob)

      expect(aliceBalanceAfter).toBe(aliceBalanceBefore - transferAmount)
      expect(bobBalanceAfter).toBe(bobBalanceBefore + transferAmount)

      const offchainMessage: OffchainMessage = {
        ciphertext: send.offchainMessages[0].payload,
        recipient: bob.getAddress(),
        tx_hash: send.receipt.txHash.hash,
        anchor_block_timestamp: send.offchainMessages[0].anchorBlockTimestamp,
      }
      console.log("offchainMessage:", offchainMessage)

      // Consume the offchain message locally as Bob; offchain_receive is not a network tx.
      const eventInfo = await tokenContract.methods
        .offchain_receive([offchainMessage])
        .simulate({ from: bob.getAddress() })

      // get the event from the pxe
      const event = await wallet.getPrivateEvents<TransferEvent>(
        ObsidionTokenContract.events.TransferEvent,
        {
          contractAddress: tokenContract.address,
          fromBlock: BlockNumber(send.receipt.blockNumber!),
          toBlock: BlockNumber(send.receipt.blockNumber! + 1),
          scopes: [bob.getAddress()],
        },
      )

      console.log("event:", event)
    },
    TIMEOUT,
  )

  it("sends the same tx again and gets the same event", async () => {
    // this to check u can send the same event and there is no collision or something like that.
    const aliceBalanceBefore = await balanceOf(alice)
    const bobBalanceBefore = await balanceOf(bob)

    const transfer = tokenContract.methods.transfer_private_to_private(
      alice.getAddress(),
      bob.getAddress(),
      transferAmount,
      0,
    )

    const send = await transfer.send({ from: alice.getAddress() })

    const aliceBalanceAfter = await balanceOf(alice)
    const bobBalanceAfter = await balanceOf(bob)

    const offchainMessage: OffchainMessage = {
      ciphertext: send.offchainMessages[0].payload,
      recipient: bob.getAddress(),
      tx_hash: send.receipt.txHash.hash,
      anchor_block_timestamp: send.offchainMessages[0].anchorBlockTimestamp,
    }

    const eventInfo = await tokenContract.methods
      .offchain_receive([offchainMessage])
      .simulate({ from: bob.getAddress() })

    const event = await wallet.getPrivateEvents<TransferEvent>(
      ObsidionTokenContract.events.TransferEvent,
      {
        contractAddress: tokenContract.address,
        fromBlock: BlockNumber(send.receipt.blockNumber!),
        toBlock: BlockNumber(send.receipt.blockNumber! + 1),
        scopes: [bob.getAddress()],
      },
    )

    console.log("event:", event)

    expect(event).toHaveLength(1)
    expect(event[0].event).toStrictEqual({
      from: alice.getAddress(),
      to: bob.getAddress(),
      amount: transferAmount,
    })

    expect(aliceBalanceAfter).toBe(aliceBalanceBefore - transferAmount)
    expect(bobBalanceAfter).toBe(bobBalanceBefore + transferAmount)
  })
})
