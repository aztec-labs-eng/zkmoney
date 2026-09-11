// Built and executed inside the frozen wallet/SDK checkout. Never import from the destination SDK.
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import {
  ObsidionWallet,
  ContractService,
  NodeContractServiceStorage,
  Network,
  DEFAULT_CONTRACTS,
  TokenService,
} from "@obsidion/sdk"
import { OxidePortalContract, PoolAbi } from "@oxide/l1-contracts"
import { toRewardContextArgs } from "@oxide/l1-contracts/pool.js"
import { getRefundableFrozenNotes } from "@oxide/oxide-client/frozen_notes.js"
import { buildProcessRefundFrozenNotesRequest } from "@oxide/oxide-client/atlatl/process_refund_requests.js"
import { RemoteTeeSigner } from "@oxide/oxide-client/remote_signer.js"
import { computeNoteNullifier } from "@oxide/oxide-lib/hash.js"
import { MAX_FROZEN_NOTES_PER_REFUND } from "@oxide/refund-proof/frozen_notes_refund/types.js"
import { createPublicClient, defineChain, encodeFunctionData, http, keccak256, toHex } from "viem"

export const SOURCE_GENERATION = {
  aztec: "4.3.0",
  wallet: "972bd9b1c5f6dd9da3240d1d3d7c10143e3e8815",
  oxide: "a1294664791d86a3b5b3e9a9da30e4140908cbfd",
}

/** Source-generation contract adapter. Secrets stay in this realm; only public DTOs leave it. */
export async function createFrozenRuntime(
  config,
  {
    connectSigner = RemoteTeeSigner.connect.bind(RemoteTeeSigner),
    createWallet = ObsidionWallet.create.bind(ObsidionWallet),
  } = {},
) {
  const node = createAztecNodeClient(config.nodeUrl)
  const info = await node.getNodeInfo()
  if (
    info.nodeVersion.replace(/^v/, "") !== SOURCE_GENERATION.aztec ||
    String(info.rollupVersion) !== config.rollupVersion ||
    info.l1ContractAddresses.rollupAddress.toString().toLowerCase() !== config.rollup.toLowerCase()
  ) {
    throw new Error("Source node does not match the frozen v4 generation")
  }
  const chainId = Number(config.chainId)
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("Invalid source L1 chain")
  const chain = defineChain({
    id: chainId,
    name: "Migration source",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.l1Url] } },
  })
  const client = createPublicClient({ chain, transport: http(config.l1Url) })
  const portal = new OxidePortalContract(client, config.portal)
  const validate = async (destinationAsset) => {
    const [pool, token, rollup, version, asset, frozen, chain] = await Promise.all([
      portal.getPool(),
      portal.getL2Portal(),
      portal.getRollup(),
      portal.getRollupVersion(),
      portal.getUnderlying(),
      portal.isFrozen(),
      client.getChainId(),
    ])
    if (
      !frozen ||
      String(chain) !== config.chainId ||
      pool.toString().toLowerCase() !== config.pool.toLowerCase() ||
      token.toString().toLowerCase() !== config.token.toLowerCase() ||
      rollup.toString().toLowerCase() !== config.rollup.toLowerCase() ||
      String(version) !== config.rollupVersion ||
      asset.toString().toLowerCase() !== destinationAsset.toLowerCase()
    ) {
      throw new Error("Source deployment or settlement asset changed")
    }
  }
  await validate(config.destinationAsset)
  if (!["alpha", "alpha-test"].includes(config.accountContract))
    throw new Error("Unsupported frozen account contract")
  class SourceWallet extends ObsidionWallet {
    getAccountContractName() {
      return config.accountContract === "alpha-test"
        ? DEFAULT_CONTRACTS.obsidionAccountAlphaTest
        : DEFAULT_CONTRACTS.obsidionAccountAlpha
    }
    static async open() {
      const underlying = await createWallet(node, {
        proverEnabled: false,
        dataDirectory: `migration-v4-${config.rollup}-${config.account}`,
      })
      return new SourceWallet(underlying.pxe, node)
    }
  }
  const wallet = await SourceWallet.open()
  // No operation in this realm may submit a transaction on the frozen source.
  wallet.sendTx = async () => {
    throw new Error("Transactions on the frozen source are forbidden")
  }
  try {
    ContractService.resetInstance()
    const contracts = ContractService.getInstance(
      new NodeContractServiceStorage("migration-v4", Network.SANDBOX),
      node,
      wallet.pxe,
      Network.SANDBOX,
      { source: "local-ledger", oxideEnvProfile: null, useHardcodedArtifact: true },
      "",
    )
    await contracts.setContractAddress(
      DEFAULT_CONTRACTS.assertedToken,
      AztecAddress.fromString(config.token),
    )
    const account = await wallet.getObsidionAccountWallet(
      Fr.fromString(config.secretKey),
      {
        getPubkeys: async () => [
          Buffer.from(config.publicKeyX.slice(2), "hex"),
          Buffer.from(config.publicKeyY.slice(2), "hex"),
        ],
        createAuthWit: async () => {
          throw new Error("Source refund enumeration must use the wallet's simulation path")
        },
      },
      { register: true },
    )
    if (account.getAddress().toString().toLowerCase() !== config.account.toLowerCase())
      throw new Error("Frozen account derivation changed")
    // Restore the source wallet's sender address book before private-note discovery. A cold PXE
    // cannot discover incoming v4 tags from the account key alone.
    for (const sender of config.senders ?? [])
      await wallet.pxe.registerSender(AztecAddress.fromString(sender))
    const signer = await connectSigner(config.enclaveUrl, portal)
    const service = await TokenService.create(
      wallet,
      account,
      AztecAddress.fromString(config.token),
      signer,
    )
    const token = await service.getTokenContract()
    const resolveSpendMetadata = await account.makeSpendMetadataResolver()
    const available = async () =>
      Promise.all(
        (
          await getRefundableFrozenNotes(portal, token, account.getAddress(), resolveSpendMetadata)
        ).map(async (note) => ({
          note,
          id: (
            await computeNoteNullifier(
              note.provenNoteHash,
              token.address,
              (
                await resolveSpendMetadata(note)
              ).masterNullifierHidingKey,
            )
          ).toString(),
        })),
      )
    const identity = keccak256(
      toHex(
        JSON.stringify({
          generation: SOURCE_GENERATION,
          chain: config.chainId,
          portal: config.portal,
          pool: config.pool,
          rollup: config.rollup,
          version: config.rollupVersion,
          token: config.token,
          account: config.account,
          subsidyManager: config.subsidyManager,
        }),
      ),
    )
    return {
      identity,
      validate,
      candidates: async () => ({
        maxBatchSize: MAX_FROZEN_NOTES_PER_REFUND,
        notes: (await available()).map(({ id, note }) => ({
          id,
          amount: String(note.amount.toBigInt()),
        })),
      }),
      refunded: async (selection) =>
        selection.length > 0 &&
        (
          await Promise.all(selection.map((id) => portal.isRefundNullifierSpent(Fr.fromString(id))))
        ).every(Boolean),
      build: async (selection, recipient, processorTip) => {
        await validate(config.destinationAsset)
        if (
          !selection.length ||
          selection.length > MAX_FROZEN_NOTES_PER_REFUND ||
          new Set(selection).size !== selection.length
        )
          throw new Error("Invalid source batch selection")
        const candidates = new Map((await available()).map(({ id, note }) => [id, note]))
        const notes = selection.map((id) => {
          const note = candidates.get(id)
          if (!note) throw new Error("A selected source note is no longer refundable")
          return note
        })
        const amount = notes.reduce((sum, note) => sum + note.amount.toBigInt(), 0n)
        const tip = BigInt(processorTip)
        if (tip < 0n || amount <= tip)
          throw new Error("Source batch cannot pay its execution quote")
        const request = await buildProcessRefundFrozenNotesRequest(
          { portal, node, signer, l2Token: token.address },
          {
            l1Recipient: EthAddress.fromString(recipient),
            notesToRefund: notes,
            processorTip: tip,
            resolveSpendMetadata,
          },
        )
        return {
          amount,
          operation: {
            target: config.pool,
            payoutToken: config.destinationAsset,
            calldata: encodeFunctionData({
              abi: PoolAbi,
              functionName: "processWithdrawals",
              args: [
                config.portal,
                config.subsidyManager,
                [
                  {
                    processData: request.processData,
                    subsidyContext: toRewardContextArgs(request.subsidyContext),
                  },
                ],
                { perOp: 0n, batch: 0n },
              ],
            }),
          },
        }
      },
      close: () => wallet.pxe.stop(),
    }
  } catch (error) {
    await wallet.pxe.stop()
    throw error
  }
}
