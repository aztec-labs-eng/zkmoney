/**
 * Node-side Aztec sandbox wallet bootstrap.
 *
 * Mirrors the bootstrap pattern from `packages/backend/bridge-relayer/src/createRelayerBackend.ts`
 * and the deploy-script's sponsor-FPC handling in `packages/backend/src/deploy.ts`:
 *   - in-process PXE via `ObsidionWalletBackend.create(node)` (`@aztec/pxe/server`)
 *   - sponsor FPC: prefer the deployed sandbox SponsorFPC fetched via
 *     `ContractService` from `address-registry`; fall back to Aztec Labs'
 *     default `SponsoredFPC` only if the registry has no entry
 *   - deterministic Schnorr admin account derived from the CLI's Aztec secret
 *
 * NOTE: the previous `drip(amount)` faucet wrapper has been removed in U7.
 * The wallet must be pre-funded via the L1-deposit flow before
 * `transferToTag` will succeed — see `commands/sendPayment.ts` for the
 * known-regression note.
 */

import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys, deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { loadOxideManifestTuple } from "@obsidion/front-core/dist/oxide/loadOxideManifestTuple.js"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  Network,
  ObsidionFeeJuicePaymentMethod,
  TokenService,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  loadTeeSigner,
  type NetworkType,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { ContractSource, EffectiveOxidePointer } from "./config.ts"
import type { Identity } from "./identity.ts"
import { updatePersistedIdentity } from "./identity.ts"
import { log } from "./log.ts"

export interface AztecWallet {
  /** L2 address of the CLI account on the sandbox. */
  l2Address: string
  /** Default token (BOLD) address resolved from the address registry. */
  defaultTokenAddress: string
  tokenSymbol: string
  tokenDecimals: number
  /** Exposed for the front-core pipeline adapters (verifier, NodeLike, tag resolver). */
  tokenService: TokenService
  backend: ObsidionWalletBackend
  account: Awaited<ReturnType<ObsidionWalletBackend["createAdminAccount"]>>["account"]
  /**
   * Tag-to-tag private transfer via TokenService. Amount is human-readable
   * (e.g. "10" for 10 BOLD). Returns the L2 tx hash and the parsed atomic
   * amount. Under codec 2.0 the recipient discovers the on-chain
   * `TransferEvent` via PXE sync — no offchain envelope is shipped on the
   * XMTP wire.
   */
  transferToTag(args: { recipientL2Address: string; amount: string }): Promise<{
    txHash: string
    amountAtomic: bigint
  }>
  /** Private balance in atomic units. */
  getBalance(): Promise<bigint>
  /**
   * Drive `TokenService.verifyTransferClaims` against the recipient's PXE
   * and return whether the on-chain `TransferEvent` matches the claimed
   * sender / recipient / amount. Used by the `listen` command to
   * exercise the full receive path — the bot doesn't otherwise need this
   * in production.
   */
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
  /** Registry mode only; ignored when contractSource is a profile. */
  addressRegistryUrl: string
  contractSource: ContractSource
  /** One pointer for every manifest reader, so they cannot land on different documents. */
  oxidePointer: EffectiveOxidePointer
  /** L1 config for the TEE co-signer (sends dispatch through it). */
  l1RpcUrl: string
}

/**
 * Resolve the fee payment method for sandbox txs.
 *
 * Priority (matches deploy.ts setupFeePaymentMethod):
 *   1. Our deployed `sponsorFPC` from the address registry, wrapped in
 *      `ObsidionFeeJuicePaymentMethod` (the FPC the wallet uses in production).
 *   2. Aztec Labs' default `SponsoredFPC` registered manually on the PXE.
 */
async function resolveFeePaymentMethod(
  backend: ObsidionWalletBackend,
  contractService: ContractService,
): Promise<FeePaymentMethod> {
  const ourFpc = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (ourFpc) {
    try {
      const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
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
  const { identity, nodeUrl, network, addressRegistryUrl } = opts

  log.info("connecting to Aztec node", { nodeUrl })
  const aztecNode = createAztecNodeClient(nodeUrl)

  // Prover off on sandbox (fast iteration), on for testnet/mainnet where the
  // network rejects unproven txs. Matches `bridge-relayer` (createRelayerBackend.ts:79).
  const proverEnabled = network !== Network.SANDBOX
  const backend = await ObsidionWalletBackend.create(aztecNode, { proverEnabled })
  log.info(`PXE created (prover: ${proverEnabled ? "enabled" : "disabled"})`)

  // Fresh ContractService scoped to this run. The mobile path uses a singleton;
  // ours is local so we don't pollute global state if multiple wallets share a
  // process.
  ContractService.resetInstance()
  const networkType: NetworkType = network as NetworkType
  const csStorage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, networkType)
  // Profile mode passes the pointer explicitly so the TEE signer, tag resolution and this service
  // all overlay the SAME manifest. Registry mode must keep passing none — omitting it selects the
  // per-network default, while supplying one wins outright and would change today's behaviour.
  const contractService =
    opts.contractSource.kind === "profile"
      ? ContractService.getInstance(csStorage, aztecNode, backend.pxe, networkType, {
          useHardcodedArtifact: true,
          source: "profile",
          config: opts.contractSource.snapshot,
          oxideEnvProfile: {
            manifestUrl: opts.oxidePointer.manifestUrl,
            version: opts.oxidePointer.version,
            expectedGitSha: opts.oxidePointer.expectedGitSha,
          },
        })
      : ContractService.getInstance(
          csStorage,
          aztecNode,
          backend.pxe,
          networkType,
          { useHardcodedArtifact: true },
          addressRegistryUrl,
        )
  if (opts.contractSource.kind === "registry") {
    await contractService.fetchAddressesForRegistry()
  }

  const sponsoredFeePaymentMethod = await resolveFeePaymentMethod(backend, contractService)

  // Deterministic salt = Fr.ONE matches the relayer; same secret → same L2
  // address across runs.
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

  // TokenService now owns contract registration, artifact lookup, decimal
  // handling, AND the L1<->L2 bridge surface (post-U3 merge). The mobile
  // wallet uses the same service, so the bot stays in lock-step with the
  // deployed token's actual ABI.
  const tokenService = await TokenService.create(backend, account)
  const tokenInfo = await tokenService.fetchTokenInformation()

  // Sends dispatch through the oxide TEE co-signer; wire it from the manifest's
  // enclave. Fail-soft: receive/verify flows don't need it, and the sdk throws a
  // clear error if a send runs without one.
  try {
    const tuple = await loadOxideManifestTuple({
      manifestUrl: opts.oxidePointer.manifestUrl,
      version: opts.oxidePointer.version,
      expectedGitSha: opts.oxidePointer.expectedGitSha,
      network: network as Network,
    })
    // Read-only viem surface; the mnemonic is anvil's public dev one (sandbox) and
    // is only used to satisfy the extended-client account slot, never to sign.
    const l1Client = createExtendedL1Client(
      [opts.l1RpcUrl],
      "test test test test test test test test test test test junk",
    )
    const teeSigner = await loadTeeSigner(tuple.enclaveUrl, tuple.portal as `0x${string}`, l1Client)
    tokenService.setTeeSigner(teeSigner)
    log.info("TEE signer connected", { enclaveUrl: tuple.enclaveUrl })
  } catch (err) {
    log.warn("TEE signer not connected — sends will fail until the enclave is reachable", {
      message: err instanceof Error ? err.message : String(err),
    })
  }

  // TEE-dispatch sends require spend metadata for every nullified note. The bot's
  // Schnorr admin account binds it directly from its own key material (the
  // "Schnorr fixtures" path named by TokenService.sendToken's contract).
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
  // Lazily spent deposits need the recipient's address preimage + nullifier hiding key
  // (ObsidionAccounts derive these themselves; Schnorr accounts bind them manually).
  const resolveDepositSpendMetadata = async (recipient: AztecAddress) => {
    if (recipient.toString() !== account.getAddress().toString()) {
      throw new Error(`deposit-spend metadata requested for foreign recipient ${recipient}`)
    }
    return {
      ownerAddressPreimage: account.getCompleteAddress(),
      masterNullifierHidingKey: (await deriveKeys(identity.secretFr)).masterNullifierHidingSecretKey,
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
        sendOptions: {
          from: account.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      })

      // Early-broadcast mode: we send the message as soon as the tx is submitted.
      const txHashString = await result.txHash
      const sentTxEffects = (await result.sentTx) as { amount?: bigint }
      const amountAtomic = sentTxEffects?.amount ?? 0n

      log.info("transfer submitted (early broadcast)", {
        txHash: txHashString,
        amountAtomic: amountAtomic.toString(),
      })

      // Fire-and-forget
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
      return tokenService.getBalance()
    },
    async verifyTransferByClaims(args) {
      return registerSenderThenVerify({ pxe: backend.pxe, tokenService, account }, args)
    },
  }
}

/**
 * Register the sender with PXE, then verify the transfer claims. Registration
 * must come first: without it PXE never decrypts the on-chain TransferEvent
 * into the recipient's scope and the notes stay invisible/unspendable (mirrors
 * web's createTransferVerifier adapter).
 */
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
    // Bubble amount is already atomic (`m.content.amount` is a stringified
    // atomic bigint per the codec schema), so skip TokenService's
    // human-readable parse.
    useRawAmount: true,
  })
  return result.ok
}

