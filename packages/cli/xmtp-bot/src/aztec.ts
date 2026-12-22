import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys, deriveMasterIncomingViewingSecretKey } from "@aztec-labs/stdlib/keys"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { loadOxideManifestTuple } from "@obsidion/front-core/headless"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import {
  ContractService,
  NodeContractServiceStorage,
  DEFAULT_CONTRACTS,
  Network,
  ObsidionFeeJuicePaymentMethod,
  TokenService,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  loadTeeSigner,
  readOxideTokenImmutables,
  type NetworkType,
  AZTEC_NODE_API_KEY,
  createNode,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { ContractServiceConfig } from "@obsidion/core/types"
import type { EffectiveOxidePointer } from "./config.ts"
import type { Identity } from "./identity.ts"
import { updatePersistedIdentity } from "./identity.ts"
import { log } from "./log.ts"

export interface AztecWallet {
  l2Address: string
  defaultTokenAddress: string
  tokenSymbol: string
  tokenDecimals: number
  tokenService: TokenService
  backend: ObsidionWalletBackend
  account: Awaited<ReturnType<ObsidionWalletBackend["createAdminAccount"]>>["account"]
  transferToTag(args: {
    recipientL2Address: string
    amount: string
    requestId?: string
    senderTag?: string
    memo?: string
  }): Promise<{
    txHash: string
    amountAtomic: bigint
  }>
  getBalance(): Promise<bigint>
  verifyTransferByClaims(args: {
    senderL2Address: string
    amountAtomic: string | bigint
    txHash: string
    blockNumber: number
  }): Promise<boolean>
}

export interface GetOrCreateWalletOptions {
  identity: Identity
  nodeUrl: string
  network: string
  snapshot: ContractServiceConfig
  oxidePointer: EffectiveOxidePointer
  l1RpcUrl: string
}

async function resolveFeePaymentMethod(
  backend: ObsidionWalletBackend,
  contractService: ContractService,
): Promise<FeePaymentMethod> {
  const ourFpc = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (ourFpc) {
    try {
      const artifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.sponsorFPC,
        ourFpc,
      )
      const instance = await backend.node.getContract(ourFpc)
      if (instance) {
        await backend.pxe.registerContractClass(artifact)
        await backend.pxe.registerContract(instance)
        backend.setOwnSponsorFPCAddress(ourFpc)
        const gasSettings = GasSettings.fallback({
          maxFeesPerGas: await backend.node.getCurrentMinFees(),
          gasLimits: Gas.from((await backend.node.getNodeInfo()).txsLimits.gas),
        })
        log.info("using deployed sponsor FPC", { address: ourFpc.toString() })
        return new ObsidionFeeJuicePaymentMethod(ourFpc, gasSettings)
      }
      log.warn("sponsor FPC address in registry but contract instance not on chain", {
        address: ourFpc.toString(),
      })
    } catch (err) {
      log.warn("failed to register deployed sponsor FPC, falling back to Aztec default", {
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  log.info("using Aztec Labs default SponsoredFPC")
  const instance = await getSponsoredFPCInstance()
  await backend.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await backend.pxe.registerContract(instance)
  return getSponsoredFeePaymentMethod(backend.pxe)
}

export async function getOrCreateWallet(opts: GetOrCreateWalletOptions): Promise<AztecWallet> {
  const { identity, nodeUrl, network } = opts

  log.info("connecting to Aztec node", { nodeUrl })
  const aztecNode = createNode(nodeUrl, AZTEC_NODE_API_KEY)

  const proverEnabled = network !== Network.SANDBOX
  const networkType: NetworkType = network as NetworkType
  const csStorage = new NodeContractServiceStorage(networkType)
  const tuple = await loadOxideManifestTuple({
    manifestUrl: opts.oxidePointer.manifestUrl,
    portal: opts.oxidePointer.portal,
    expectedGitSha: opts.oxidePointer.expectedGitSha,
    network: network as Network,
  })
  const l1Client = createExtendedL1Client(
    [opts.l1RpcUrl],
    "test test test test test test test test test test test junk",
  )
  const portal = new OxidePortalContract(l1Client, tuple.portal as `0x${string}`)
  const backend = await ObsidionWalletBackend.create(aztecNode, { proverEnabled }, undefined, {
    contractService: (node, pxe) =>
      new ContractService(csStorage, node, pxe, networkType, {
        source: "profile",
        config: opts.snapshot,
        oxideEnvProfile: {
          manifestUrl: opts.oxidePointer.manifestUrl,
          portal: opts.oxidePointer.portal,
          expectedGitSha: opts.oxidePointer.expectedGitSha,
        },
      }),
    tokenImmutables: () => readOxideTokenImmutables(portal),
  })
  log.info(`PXE created (prover: ${proverEnabled ? "enabled" : "disabled"})`)
  const contractService = backend.contractService

  const sponsoredFeePaymentMethod = await resolveFeePaymentMethod(backend, contractService)

  const salt = Fr.ONE
  const { account } = await backend.createAdminAccount(
    identity.secretFr,
    salt,
    undefined,
    sponsoredFeePaymentMethod,
  )
  const l2Address = account.getAddress().toString()
  log.info("admin account ready", { l2Address })

  if (identity.persisted.l2Address !== l2Address) {
    updatePersistedIdentity(identity, { l2Address })
  }

  const tokenService = await TokenService.create(backend, account)
  const tokenInfo = await tokenService.fetchTokenInformation()

  try {
    const teeSigner = await loadTeeSigner(tuple.enclaveUrl, tuple.portal as `0x${string}`, l1Client)
    tokenService.setTeeSigner(teeSigner)
    log.info("TEE signer connected", { enclaveUrl: tuple.enclaveUrl })
  } catch (err) {
    log.warn("TEE signer not connected — sends will fail until the enclave is reachable", {
      message: err instanceof Error ? err.message : String(err),
    })
  }

  const resolveSpendMetadata: SpendMetadataResolver = async (nullified) => {
    if (nullified.owner.toString() !== account.getAddress().toString()) {
      throw new Error(`spend metadata requested for foreign owner ${nullified.owner}`)
    }
    return buildSpendMetadata({
      secret: identity.secretFr,
      salt,
      signingKey: deriveMasterIncomingViewingSecretKey(identity.secretFr),
      initializerless: false,
      creationTxHash: nullified.creationTxHash,
    })
  }
  const resolveDepositSpendMetadata = async (recipient: AztecAddress) => {
    if (recipient.toString() !== account.getAddress().toString()) {
      throw new Error(`deposit-spend metadata requested for foreign recipient ${recipient}`)
    }
    return {
      ownerAddressPreimage: account.getCompleteAddress(),
      masterNullifierHidingKey: (await deriveKeys(identity.secretFr))
        .masterNullifierHidingSecretKey,
    }
  }

  return {
    l2Address,
    defaultTokenAddress: tokenInfo.address,
    tokenSymbol: tokenInfo.symbol,
    tokenDecimals: tokenInfo.decimals,
    tokenService,
    backend,
    account,
    async transferToTag(args) {
      log.info("submitting transfer", {
        from: l2Address,
        to: args.recipientL2Address,
        token: tokenInfo.address,
        amount: args.amount,
      })
      const recipientAddress = AztecAddress.fromStringUnsafe(args.recipientL2Address)
      const result = await tokenService.sendToken(recipientAddress, args.amount, {
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
        requestId: args.requestId,
        senderTag: args.senderTag,
        memo: args.memo,
        sendOptions: {
          from: account.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      })

      const txHashString = await result.txHash
      const sentTxEffects = (await result.sentTx) as { amount?: bigint }
      const amountAtomic = sentTxEffects?.amount ?? 0n

      log.info("transfer submitted", {
        txHash: txHashString,
        amountAtomic: amountAtomic.toString(),
      })

      void result.txPromise
        .then((settled) => {
          log.info("transfer landed", {
            txHash: settled.txHash,
            amountAtomic: settled.amount.toString(),
          })
        })
        .catch((err) => {
          log.warn("transfer txPromise rejected", { txHash: txHashString, err })
        })

      return {
        txHash: txHashString,
        amountAtomic,
      }
    },
    async getBalance() {
      const { value } = await backend.atAnchor(() => tokenService.getBalance(), { fresh: true })
      return value
    },
    async verifyTransferByClaims(args) {
      return registerSenderThenVerify({ pxe: backend.pxe, tokenService, account }, args)
    },
  }
}

export async function registerSenderThenVerify(
  deps: {
    pxe: unknown
    tokenService: Pick<TokenService, "verifyTransferClaims">
    account: { getAddress(): AztecAddress }
  },
  args: {
    senderL2Address: string
    amountAtomic: string | bigint
    txHash: string
    blockNumber: number
  },
): Promise<boolean> {
  const sender = AztecAddress.fromStringUnsafe(args.senderL2Address)
  try {
    const pxe = deps.pxe as {
      registerTaggingSecretSource?: (args: unknown) => Promise<unknown>
      registerSender?: (sender: unknown) => Promise<unknown>
    }
    if (typeof pxe.registerTaggingSecretSource === "function") {
      await pxe.registerTaggingSecretSource({ kind: "address-derived", sender })
    } else {
      await pxe.registerSender?.(sender)
    }
  } catch (err) {
    log.warn("sender registration failed; verify may not surface the event", {
      message: err instanceof Error ? err.message : String(err),
    })
  }
  const result = await deps.tokenService.verifyTransferClaims({
    sender,
    recipient: deps.account.getAddress(),
    amount: args.amountAtomic,
    blockNumber: args.blockNumber,
    txHash: TxHash.fromString(args.txHash),
    recipientAccount: deps.account as never,
    useRawAmount: true,
  })
  return result.ok
}
