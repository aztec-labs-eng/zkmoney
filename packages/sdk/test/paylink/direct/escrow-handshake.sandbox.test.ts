/**
 * Probe: a PXE that never saw the creator finds a new link's escrow note with the escrow keys
 * alone, and an old link's note with its `escrowTagSecret`.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL.
 */

import { beforeAll, it, describe, expect } from "vitest"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { defaultMessagingSecretStrategy } from "@aztec-labs/pxe/config"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"

import { SENDER_ACCOUNT_INDEX } from "../../utils/index.js"
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../utils/oxide/oxideTokenSandbox.js"
import { sandboxTokenImmutables } from "../../utils/oxide/sandboxTokenImmutables.js"
import { type ContractService, DEFAULT_CONTRACTS } from "../../../src/index.js"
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
  // Escrows tagged the way a PXE did before handshake tagging.
  const legacyEscrows = new Set<string>()

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
      pxeOptions: {
        loggers: {},
        hooks: {
          resolveMessagingSecretStrategy: async (request) =>
            legacyEscrows.has(request.recipient.toString()) &&
            request.deliveryMode === "unconstrained"
              ? { type: "address-derived" }
              : defaultMessagingSecretStrategy(request),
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
    // Tag sender is the creator, as in a deposit.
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
    return { escrow, keys, link: decodePaylinkInline(encodePaylinkInline(link)) }
  }

  /** No creator account, no registered senders. */
  async function newReader(name: string) {
    const reader = await ObsidionWalletTest.create(
      node,
      { dataDirectory: `pxe-${name}-${process.env.VITEST_POOL_ID ?? "0"}-${Date.now()}` },
      undefined,
      { contractService: () => contractService, tokenImmutables: sandboxTokenImmutables },
    )
    await reader.pxe.registerContractClass(tokenArtifact)
    await reader.pxe.registerContract((await node.getContract(tokenAddress))!)
    await reader.ensureTokenImmutablesStored(contractService, tokenAddress)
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

    // Control: the escrow keys alone miss the old tag.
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
