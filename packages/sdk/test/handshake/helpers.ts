import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import type { AztecNode } from "@aztec/aztec.js/node"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { TokenContract, TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import {
  HandshakeRegistryArtifact,
  getStandardHandshakeRegistry,
} from "@aztec/standard-contracts/handshake-registry"
import {
  ContractService,
  CONTRACT_SERVICE_VERSION,
  EcdsaK256AlphaAuthProvider,
  Network,
  NodeContractServiceStorage,
  ObsidionAccount,
  TokenService,
} from "../../src/index.js"
import { buildTeeOperation } from "../../src/services/teeOperation.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { setupTest, setupAdditionalPXE } from "../utils/helper.js"
import { profileExecutionPayload, type Profiled } from "../utils/profiler.js"

/**
 * Publishes the HandshakeRegistry standard contract on-chain (class + instance) if not already
 * present, and registers the artifact with the wallet's PXE. Idempotent — safe to call from every
 * test file that exercises constrained delivery. Mirrors the vendored upstream helper
 * (end-to-end/src/fixtures/setup.ts `ensureHandshakeRegistryPublished`).
 */
export async function ensureHandshakeRegistryPublished(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
): Promise<void> {
  const { instance, contractClass } = await getStandardHandshakeRegistry()
  if (
    !(await wallet.getContractClassMetadata(contractClass.id)).isContractClassPubliclyRegistered
  ) {
    await (await publishContractClass(wallet, HandshakeRegistryArtifact)).send({ from })
  }
  if (!(await wallet.getContractMetadata(instance.address)).isContractPublished) {
    await publishInstance(wallet, instance).send({ from })
  }
  await wallet.registerContract(instance, HandshakeRegistryArtifact)
}

/**
 * Creates a fresh (non-genesis-funded) Obsidion account on the given wallet's PXE. The account is
 * initializerless: it deploys/initializes itself via `entrypoint_setup` inside its first
 * (sponsored) transaction. Mirrors alpha_account.test.ts `createAlphaTestAccount`.
 */
export async function createFreshAccount(wallet: ObsidionWalletTest): Promise<{
  account: ObsidionAccount
  authProvider: EcdsaK256AlphaAuthProvider
  secretKey: Fr
}> {
  // Re-point the ContractService singleton at THIS wallet's PXE before creating the account:
  // ObsidionAccountContractManager captures ContractService.getInstance() and registers the
  // account contract + keys on the singleton's PXE. Without this, a second-PXE account silently
  // registers on the first PXE (see the proving-PXE note in alpha_account.test.ts). Captured
  // references in previously created managers keep pointing at their original instance.
  ContractService.resetInstance()
  ContractService.getInstance(
    new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX),
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    { useHardcodedArtifact: true, useLocalArtifactForToken: true },
    "",
  )

  const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
  const secretKey = Fr.random()
  const account = await wallet.createObsidionAccount(secretKey, authProvider)
  return { account, authProvider, secretKey }
}

/** The `{from, to, amount}` field shape shared by the upstream Token's `Transfer` event and the
 * AssertedToken's `TransferEvent`. */
export interface TransferEventFields {
  from: { toString(): string }
  to: { toString(): string }
  amount: bigint
}

/** Reads a private balance as the owner (simulate syncs the owning PXE first). */
export async function privateBalance(
  token: TokenContract,
  owner: { toString(): string },
): Promise<bigint> {
  const res: any = await token.methods
    .balance_of_private(owner as any)
    .simulate({ from: owner as any })
  return BigInt(res?.result ?? res)
}

export interface UpstreamTokenTwoPxe {
  node: AztecNode
  walletA: ObsidionWalletTest
  walletB: ObsidionWalletTest
  funder: ObsidionAccount
  sender: ObsidionAccount
  recipient: ObsidionAccount
  tokenA: TokenContract
  tokenB: TokenContract
}

/**
 * The shared bring-up for the upstream-Token profile tests: fresh funder deploys the v5 `Token`
 * and mints to a fresh sender on PXE A; a fresh recipient's keys exist only on PXE B; the
 * HandshakeRegistry is published and the token registered on both PXEs.
 */
export async function setupUpstreamTokenTwoPxe(mint: bigint): Promise<UpstreamTokenTwoPxe> {
  const setup = await setupTest()
  const node = setup.node
  const walletA = setup.wallet
  const { account: funder } = await createFreshAccount(walletA)
  const deployment = Contract.deploy(
    walletA,
    TokenContractArtifact,
    [funder.getAddress(), "Spike Token", "SPK", 18n],
    "constructor",
  )
  const deployResult = await deployment.send({ from: funder.getAddress() } as any)
  const tokenA = deployResult.contract as TokenContract
  const tokenInstance = await deployment.getInstance()
  const { account: sender } = await createFreshAccount(walletA)
  await tokenA.methods
    .mint_to_private(sender.getAddress(), mint)
    .send({ from: funder.getAddress() } as any)
  await ensureHandshakeRegistryPublished(walletA, funder.getAddress())

  const setupB = await setupAdditionalPXE(node)
  const walletB = setupB.wallet
  const { account: recipient } = await createFreshAccount(walletB)
  await ensureHandshakeRegistryPublished(walletB, setupB.accounts[0]!.getAddress())
  await walletB.pxe.registerContractClass(TokenContractArtifact)
  await walletB.pxe.registerContract(tokenInstance)
  const tokenB = TokenContract.at(tokenA.address, walletB)

  return { node, walletA, walletB, funder, sender, recipient, tokenA, tokenB }
}

/**
 * Scans the recipient's discovered private events (syncing their PXE first) and returns the
 * transfer events addressed to them with the given amount. Works for both the upstream Token's
 * `Transfer` and the AssertedToken's `TransferEvent` — pass the matching event definition.
 */
export async function findIncomingTransfers(
  wallet: ObsidionWalletTest,
  node: AztecNode,
  eventDef: unknown,
  contractAddress: { toString(): string },
  recipient: { toString(): string },
  amount: bigint,
): Promise<TransferEventFields[]> {
  const currentBlock = await node.getBlockNumber()
  const events = await wallet.getPrivateEvents<TransferEventFields>(eventDef as any, {
    contractAddress: contractAddress as any,
    fromBlock: BlockNumber(1),
    toBlock: BlockNumber(currentBlock + 1),
    scopes: [recipient as any],
  })
  return events
    .map(({ event }) => event)
    .filter((ev) => ev.to.toString() === recipient.toString() && BigInt(ev.amount) === amount)
}

/**
 * Profiles a TEE AssertedToken transfer without sending it. Reproduces the simulation-shape
 * batch `TokenService.sendToken` builds via `buildTeeOperation` ([reset_randomness_index,
 * transfer_private_to_private] with the seed capsule baked into the call — the exact shape the
 * wallet proves) and hands its payload to `wallet.profileTx`. Needed because ServiceBase's
 * `profile: true` branch silently skips `BatchCall` interactions.
 */
export async function profileTeeTransfer(
  wallet: ObsidionWalletTest,
  tokenService: TokenService,
  from: AztecAddress,
  to: AztecAddress,
  amountRaw: bigint,
  resolveSpendMetadata: unknown,
  label: string,
): Promise<Profiled> {
  const tokenContract = await (tokenService as any).getTokenContract()
  const { batchCall } = await buildTeeOperation(
    { wallet, node: wallet.node, paymentMethod: undefined } as any,
    from,
    {
      tokenContract,
      signer: (tokenService as any).getTeeSigner(),
      operations: [{ kind: "transfer", from, to, amount: amountRaw }],
      // Mirror of TokenService.buildTokenOperationCall's "transfer" case (private there).
      buildOperationCall: (op: any, capsules: any) =>
        tokenContract.methods
          .transfer_private_to_private!(op.from, op.to, op.amount, 0)
          .with({ capsules }),
      resolveSpendMetadata: resolveSpendMetadata as any,
      additionalScopes: undefined,
    },
  )
  return profileExecutionPayload(wallet, await batchCall.request(), { from, label })
}

/**
 * Per-role transaction tally the spike legs feed and the evaluation doc reads. Roles are
 * free-form ("sender", "recipient", "infra"). Log the summary at the end of each leg so the
 * numbers in docs/handshake/handshake-registry-evaluation.md come from real runs.
 */
export class TxTally {
  private counts = new Map<string, number>()

  record(role: string, label: string): void {
    this.counts.set(role, (this.counts.get(role) ?? 0) + 1)
    console.log(`[tx-tally] ${role}: ${label}`)
  }

  get(role: string): number {
    return this.counts.get(role) ?? 0
  }

  summary(): Record<string, number> {
    return Object.fromEntries(this.counts)
  }
}
