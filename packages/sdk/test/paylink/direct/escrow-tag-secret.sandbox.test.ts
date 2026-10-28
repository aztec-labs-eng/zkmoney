/**
 * Probe: a pre-shared tagging secret makes a creator-tagged escrow note
 * discoverable in a PXE that never saw the creator.
 *
 * This is the mechanism the sponsored paylink create relies on. Its deposit
 * tags the escrow's oxide-token note `(creator → escrow)` — the token delivers
 * under the tx-level tag sender — and a claimer's PXE can derive tags only for
 * `getSenders() ∪ keyStore.getAccounts()`, which never contains the creator. The
 * link therefore carries the ECDH point behind that tag, and the claimer
 * registers it as an `arbitrary-secret` source: `AppTaggingSecret` silos and
 * directs a registered point exactly as it does a sender-derived one, so the
 * tags coincide.
 *
 * The transfer here stands in for the deposit's inner
 * `transfer(creator → escrow)`: same contract, same unconstrained delivery,
 * same tx-level tag sender.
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
import { Point } from "@aztec-labs/foundation/curves/grumpkin"

import { SENDER_ACCOUNT_INDEX } from "../../utils/index.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src/index.js"
import {
  computeEscrowTagSecret,
  deriveDeterministicPaylinkKeys,
  registerEscrowTagSecret,
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
  type PaylinkDerivedKeyMaterial,
} from "../../../src/services/paylink/escrow/paylinkKeys.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"

const SENT_HUMAN = "3"

describe("escrow tag secret (creator absent from the reader's PXE)", () => {
  let node: AztecNode
  let contractService: ContractService
  let tokenAddress: AztecAddress
  let tokenArtifact: ContractArtifact
  let paylinkArtifact: ContractArtifact
  let tokenService: TokenService
  let creator: AztecAddress
  let escrow: ContractInstanceWithAddress
  let escrowKeys: PaylinkDerivedKeyMaterial
  let sent: bigint
  let sharedTagSecret: Point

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
    creator = sandbox.accounts[SENDER_ACCOUNT_INDEX]!.getAddress()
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

    // Exactly what a sponsored create puts in the link.
    sharedTagSecret = await computeEscrowTagSecret({
      instance: escrow,
      keyMaterial: escrowKeys,
      creator,
    })
  }, 900_000)

  it("unlocks the escrow balance for a reader holding only the escrow keys", async () => {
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

    // Control: the note is tagged from the creator, whom this PXE cannot derive a tag for.
    expect(await balanceOf()).toBe(0n)

    await registerEscrowTagSecret({
      wallet: reader,
      escrow: escrow.address,
      secret: sharedTagSecret,
    })

    expect(await balanceOf()).toBe(sent)
  }, 900_000)
})
