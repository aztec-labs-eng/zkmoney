/**
 * Probe: an escrow funded from the creator's account is discoverable in a PXE that never saw the
 * creator.
 *
 * The creator's PXE holds the escrow's keys, but a send from the creator to the escrow is not a
 * self-send, so the token tags it through a non-interactive handshake. A claimer's PXE discovers
 * that handshake with the escrow's keys alone, so a link needs no tag secret.
 *
 * The transfer here stands in for the deposit's inner `transfer(creator → escrow)`: same contract,
 * same unconstrained delivery, same tx-level tag sender.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL.
 */

import { beforeAll, it, describe, expect } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecNode } from "@aztec-labs/aztec.js/node"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"

import { SENDER_ACCOUNT_INDEX } from "../../utils/index.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src/index.js"
import {
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
  type PaylinkDerivedKeyMaterial,
} from "../../../src/services/paylink/escrow/paylinkKeys.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"

const SENT_HUMAN = "3"

describe("escrow handshake (creator absent from the reader's PXE)", () => {
  let node: AztecNode
  let contractService: ContractService
  let tokenAddress: AztecAddress
  let tokenArtifact: ContractArtifact
  let paylinkArtifact: ContractArtifact
  let tokenService: TokenService
  let escrow: ContractInstanceWithAddress
  let escrowKeys: PaylinkDerivedKeyMaterial
  let sent: bigint

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    node = sandbox.node
    contractService = sandbox.contractService
    tokenAddress = sandbox.tokenContract.address
    tokenService = sandbox.tokenService
    sent = BigInt(SENT_HUMAN) * 10n ** BigInt(sandbox.tokenDecimals)

    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
    paylinkArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect)

    // A counterfactual escrow, exactly as a create derives it: fixed salt, keys as the only input.
    escrowKeys = await deriveDeterministicPaylinkKeys(
      Fr.random(),
      0,
      0,
      DEFAULT_CONTRACTS.paylinkDirect,
    )
    escrow = await getContractInstanceFromInstantiationParams(paylinkArtifact, {
      salt: new Fr(0n),
      publicKeys: escrowKeys.publicKeys,
    })
    await registerPaylinkContractWithKeys({
      wallet: sandbox.wallet,
      instance: escrow,
      artifact: paylinkArtifact,
      keyMaterial: escrowKeys,
    })

    // Fund the escrow from the creator's account. `sendToken` leaves `sendMessagesAs` unset, so
    // the tag sender is the creator — the sponsored deposit's shape.
    const result: { txPromise?: Promise<unknown> } = await tokenService.sendToken(
      escrow.address,
      SENT_HUMAN,
      {
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await result.txPromise
  }, 900_000)

  it("shows the escrow balance to a reader holding only the escrow keys", async () => {
    // A PXE with the escrow's keys and nothing else: no creator account, no registered senders.
    const reader = await ObsidionWalletTest.create(node, { dataDirectory: "pxe-tagprobe" })
    await reader.pxe.registerContractClass(tokenArtifact)
    await reader.pxe.registerContract((await node.getContract(tokenAddress))!)
    await TokenService.ensureImmutablesStored(reader, contractService, tokenAddress)
    await registerPaylinkContractWithKeys({
      wallet: reader,
      instance: escrow,
      artifact: paylinkArtifact,
      keyMaterial: await derivePaylinkKeys({
        secretKey: escrowKeys.secretKey,
        fallbackKeyHash: escrowKeys.fallbackKeyHash,
      }),
    })

    const token = await Contract.at(tokenAddress, tokenArtifact, reader)
    const balanceOf = async () => {
      await reader.pxe.sync()
      const { result } = await token.methods.balance_of!(escrow.address).simulate({
        from: escrow.address,
      })
      return BigInt(result as bigint)
    }

    expect(await balanceOf()).toBe(sent)
  }, 900_000)
})
