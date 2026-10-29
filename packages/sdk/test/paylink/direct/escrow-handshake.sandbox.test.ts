/**
 * Probe: a link's escrow note is discoverable in a PXE that never saw the creator, for links made
 * both before and after handshake tagging.
 *
 * The creator's PXE holds the escrow's keys. A send from the creator to the escrow is not a
 * self-send, so the token tags it through a non-interactive handshake, which a claimer's PXE
 * discovers with the escrow's keys alone. A link made before that tagged the note with an
 * address-derived `(creator → escrow)` secret and carries `escrowTagSecret`; the creator PXE's
 * `resolveTaggingSecretStrategy` hook reproduces that tagging here.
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
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../utils/oxide/oxideTokenSandbox.js"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src/index.js"
import {
  computeEscrowTagSecret,
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
  type PaylinkDerivedKeyMaterial,
} from "../../../src/services/paylink/escrow/paylinkKeys.js"
import { registerEscrow } from "../../../src/services/paylink/escrow/escrowRegistration.js"
import {
  decodePaylinkInline,
  encodePaylinkInline,
} from "../../../src/services/paylink/link/paylinkInlineCodec.js"
import { linkChainInfo } from "../../../src/services/claimFpc/claimSponsor.js"
import type { PaylinkParams } from "../../../src/services/paylink/PaylinkService.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"

const SENT_HUMAN = "3"

describe("escrow note discovery (creator absent from the reader's PXE)", () => {
  let sandbox: OxideTokenSandbox
  let node: AztecNode
  let contractService: ContractService
  let tokenAddress: AztecAddress
  let tokenArtifact: ContractArtifact
  let paylinkArtifact: ContractArtifact
  let sent: bigint
  // Escrows the creator's PXE tags as it did before handshake tagging.
  const legacyEscrows = new Set<string>()

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
      pxeOptions: {
        loggers: {},
        hooks: {
          resolveTaggingSecretStrategy: async ({ recipient, deliveryMode }) =>
            legacyEscrows.has(recipient.toString()) && deliveryMode === "unconstrained"
              ? { type: "address-derived" }
              : { type: "non-interactive-handshake" },
        },
      },
    })
    node = sandbox.node
    contractService = sandbox.contractService
    tokenAddress = sandbox.tokenContract.address
    sent = BigInt(SENT_HUMAN) * 10n ** BigInt(sandbox.tokenDecimals)
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
    paylinkArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect)
  }, 900_000)

  /** A counterfactual escrow, derived as a create derives it, funded from the creator's account. */
  async function fundEscrow(legacy: boolean): Promise<{
    escrow: ContractInstanceWithAddress
    keys: PaylinkDerivedKeyMaterial
    link: PaylinkParams
  }> {
    const keys = await deriveDeterministicPaylinkKeys(
      Fr.random(),
      0,
      0,
      DEFAULT_CONTRACTS.paylinkDirect,
    )
    const escrow = await getContractInstanceFromInstantiationParams(paylinkArtifact, {
      salt: new Fr(0n),
      publicKeys: keys.publicKeys,
    })
    if (legacy) legacyEscrows.add(escrow.address.toString())
    await registerPaylinkContractWithKeys({
      wallet: sandbox.wallet,
      instance: escrow,
      artifact: paylinkArtifact,
      keyMaterial: keys,
    })
    // `sendToken` leaves `sendMessagesAs` unset, so the tag sender is the creator, as in a deposit.
    const result: { txPromise?: Promise<unknown> } = await sandbox.tokenService.sendToken(
      escrow.address,
      SENT_HUMAN,
      {
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await result.txPromise

    const link: PaylinkParams = {
      secret: keys.secretKey,
      paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
      fallbackKeyHash: keys.fallbackKeyHash,
      classId: escrow.currentContractClassId,
      ...(await linkChainInfo(sandbox.wallet)),
      ...(legacy
        ? {
            escrowTagSecret: await computeEscrowTagSecret({
              instance: escrow,
              keyMaterial: keys,
              creator: sandbox.accounts[SENDER_ACCOUNT_INDEX]!.getAddress(),
            }),
          }
        : {}),
    }
    // Through the URL codec, as a claimer receives it.
    return { escrow, keys, link: decodePaylinkInline(encodePaylinkInline(link)) }
  }

  /** A PXE with the token and nothing else: no creator account, no registered senders. */
  async function newReader(name: string) {
    const reader = await ObsidionWalletTest.create(node, {
      dataDirectory: `pxe-${name}-${process.env.VITEST_POOL_ID ?? "0"}-${Date.now()}`,
    })
    await reader.pxe.registerContractClass(tokenArtifact)
    await reader.pxe.registerContract((await node.getContract(tokenAddress))!)
    await TokenService.ensureImmutablesStored(reader, contractService, tokenAddress)
    const token = await Contract.at(tokenAddress, tokenArtifact, reader)
    const balanceOf = async (escrow: AztecAddress) => {
      await reader.pxe.sync()
      const { result } = await token.methods.balance_of!(escrow).simulate({ from: escrow })
      return BigInt(result as bigint)
    }
    return { reader, balanceOf }
  }

  it("finds a new link's escrow note with the escrow keys alone", async () => {
    const { escrow, link } = await fundEscrow(false)
    expect(link.escrowTagSecret).toBeUndefined()

    const { reader, balanceOf } = await newReader("escrow-new")
    await registerEscrow({ wallet: reader, contractService }, link)

    expect(await balanceOf(escrow.address)).toBe(sent)
  }, 900_000)

  it("finds an old link's escrow note through the link's tag secret", async () => {
    const { escrow, keys, link } = await fundEscrow(true)
    expect(link.escrowTagSecret).toBeDefined()

    // Control: the note carries the old tag, which the escrow keys alone do not reach.
    const control = await newReader("escrow-old-control")
    await registerPaylinkContractWithKeys({
      wallet: control.reader,
      instance: escrow,
      artifact: paylinkArtifact,
      keyMaterial: await derivePaylinkKeys({
        secretKey: keys.secretKey,
        fallbackKeyHash: keys.fallbackKeyHash,
      }),
    })
    expect(await control.balanceOf(escrow.address)).toBe(0n)

    const { reader, balanceOf } = await newReader("escrow-old")
    await registerEscrow({ wallet: reader, contractService }, link)

    expect(await balanceOf(escrow.address)).toBe(sent)
  }, 900_000)
})
