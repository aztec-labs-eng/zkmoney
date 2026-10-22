// The v5 source generation. Built inside a checkout of the pinned v5 wallet commit (see
// scripts/build.mjs), so every import below resolves to that commit's packages.
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { InboxContract } from "@aztec/ethereum/contracts"
import type { ViemClient } from "@aztec/ethereum/types"
import { createLogger } from "@aztec/foundation/log"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractServiceConfig, OxideEnvTuple } from "@obsidion/core/types"
import { deriveRefundableSipaSources, savingsRoute } from "@obsidion/front-core"
import {
  computeStealthRecipientHash,
  createWithdrawEventSource,
  ContractService,
  createNode,
  fetchSipaEvents,
  FrozenRefundMigrationRuntime,
  getBroadcasterArtifact,
  loadTeeSigner,
  ObsidionAccountContractManager,
  ObsidionWallet,
  passkeyRefundOwner,
  readRefundableFrozenDeposits,
  readRefundableFrozenNotes,
  syncSourcePxe,
  TokenService,
  WebAuthnAlphaAuthProvider,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { OxidePortalContract } from "@oxide/l1-contracts"
import {
  createPublicClient,
  http,
  parseAbi,
  type Address,
  type Chain,
  type PublicClient,
} from "viem"
import { foundry, mainnet, sepolia } from "viem/chains"
import { createPxeStore } from "../src/platform/storage/createPxeStore"
import {
  SOURCE_GENERATION_PROTOCOL,
  type SourceGenerationModule,
  type SourceGenerationOpenParams,
  type SourceGenerationSession,
  type SourceRefundRuntime,
} from "./protocol"

declare const __AZTEC_VERSION__: string

export const protocol = SOURCE_GENERATION_PROTOCOL
export const aztecVersion: string = __AZTEC_VERSION__

const artifacts = new Map()
const artifactStorage = {
  getArtifactCache: () => artifacts,
  setArtifactCache: (name: never, artifact: never) => void artifacts.set(name, artifact),
}

let bound: { contracts: string; node?: AztecNode } | undefined

/**
 * Binds this bundle's ContractService singleton to the source version's contracts. A session
 * rebinds it with its node and PXE, so the bundle serves one source node at a time.
 */
function bindContracts(
  o: Pick<SourceGenerationOpenParams, "network" | "contracts">,
  chain?: { node: AztecNode; pxe: ObsidionWallet["pxe"] },
) {
  const contracts = JSON.stringify(o.contracts)
  if (bound && bound.contracts === contracts && (!chain || bound.node === chain.node)) return
  if (bound?.node && chain && bound.node !== chain.node)
    throw new Error("The v5 generation serves one source node at a time")
  ContractService.resetInstance()
  ContractService.getInstance(artifactStorage, chain?.node, chain?.pxe, o.network as never, {
    source: "profile",
    config: o.contracts as ContractServiceConfig,
    oxideEnvProfile: null,
  })
  bound = { contracts, node: chain?.node }
}

export const accountAddress: SourceGenerationModule["accountAddress"] = async (o) => {
  bindContracts(o)
  const contractName = DEFAULT_CONTRACTS.obsidionAccountAlpha
  const manager = await ObsidionAccountContractManager.create(
    Fr.fromString(o.secretKey),
    o.publicKeyHex,
    {
      artifact: await ContractService.getInstance().getArtifactForContract(contractName),
      contractName,
      pxe: undefined as never,
    },
    false,
  )
  return (await manager.getCompleteAddress()).address.toString()
}

const hexBuffer = (hex: string) => Buffer.from(hex.replace(/^0x/, ""), "hex")

/** The portal binding reads the chain id from its client, as the v5 wallet's `l1ChainFor` gives it. */
const l1Chain = (id: number): Chain =>
  [mainnet, sepolia, foundry].find((chain) => chain.id === id) ?? {
    ...foundry,
    id,
    name: `Chain ${id}`,
  }

export const open: SourceGenerationModule["open"] = async (params) => {
  const node = createNode(params.nodeUrl)
  const { rollupAddress } = await node.getL1ContractAddresses()
  const store = await createPxeStore(rollupAddress.toString(), undefined)
  let wallet: ObsidionWallet
  try {
    wallet = await ObsidionWallet.create(
      node,
      { proverEnabled: params.proverEnabled },
      { loggers: { pxe: createLogger("pxe:v5") }, store },
    )
  } catch (error) {
    await store.close()
    throw error
  }
  bindContracts(params, wallet)
  const { passkey } = params.account
  const auth = new WebAuthnAlphaAuthProvider(
    hexBuffer(passkey.publicKey.x),
    hexBuffer(passkey.publicKey.y),
    (challenge) => passkey.sign(challenge),
  )
  const account = await wallet.createObsidionAccount(Fr.fromString(params.account.secretKey), auth)
  const client = createPublicClient({
    chain: l1Chain(params.l1ChainId),
    transport: http(params.l1RpcUrl),
  }) as PublicClient
  return session({ wallet, account, client, network: params.network })
}

function session(o: {
  wallet: ObsidionWallet
  account: ObsidionAccount
  client: PublicClient
  network: string
}): SourceGenerationSession {
  const { wallet, account, client } = o
  const portalOf = (tuple: OxideEnvTuple) =>
    new OxidePortalContract(client as unknown as ViemClient, tuple.portal as Address)
  // Sponsored calls run with the deployment's ClaimFPC as msg_sender, so the notes they mint for
  // the account are tagged with it. A new PXE finds those notes only with the FPC as a sender.
  const registerClaimFpc = async (tuple: OxideEnvTuple) => {
    if (tuple.fpcBeneficiary)
      await wallet.registerSender(AztecAddress.fromStringUnsafe(tuple.fpcBeneficiary))
  }
  return {
    address: account.getAddress().toString(),

    async balance({ tuple }) {
      await registerClaimFpc(tuple)
      const token = AztecAddress.fromStringUnsafe(tuple.l2Token)
      return (await (await TokenService.create(wallet, account, token)).getBalance()).toString()
    },

    async sipaSources(scan) {
      const { tuple, resolverL2Addresses } = scan
      if (!resolverL2Addresses.length)
        throw new Error("The source deployment has no resolver senders")
      for (const sender of resolverL2Addresses)
        await wallet.registerSender(AztecAddress.fromStringUnsafe(sender))
      await registerClaimFpc(tuple)
      if (!tuple.l2Broadcaster) throw new Error("The source deployment has no Broadcaster")
      const broadcaster = AztecAddress.fromStringUnsafe(tuple.l2Broadcaster)
      const instance = await wallet.node.getContract(broadcaster)
      if (!instance) throw new Error(`Broadcaster instance not found at ${tuple.l2Broadcaster}`)
      await wallet.registerContract(instance, await getBroadcasterArtifact())
      // Registers the token, whose events these are, in this PXE.
      const token = AztecAddress.fromStringUnsafe(tuple.l2Token)
      await TokenService.create(wallet, account, token)
      const events = await fetchSipaEvents(wallet, token, account.getAddress())
      const sources = await deriveRefundableSipaSources({
        events: events.map((event) => ({
          messageSecret: event.sharedSecretSalt.toString(),
          resweepable: event.resweepable,
          intentHash: event.intentHash,
        })),
        recipientL2Address: account.getAddress().toString(),
        stealthPublicKey: {
          x: BigInt(scan.stealthPublicKey.x),
          y: BigInt(scan.stealthPublicKey.y),
        },
        tuple,
        recoveryAccount: scan.recoveryAccount,
      })
      return Promise.all(
        sources.map(async ({ sipaAddress, recipientL2Address, messageSecret }) => ({
          sipaAddress,
          recipientL2Address,
          messageSecret,
          recipientCommitment: (
            await computeStealthRecipientHash(
              Fr.fromString(messageSecret),
              AztecAddress.fromStringUnsafe(recipientL2Address),
            )
          ).toString(),
        })),
      )
    },

    async savingsMoves({ tuple }) {
      await registerClaimFpc(tuple)
      await TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(tuple.l2Token))
      const source = createWithdrawEventSource({
        wallet,
        tokenAddress: tuple.l2Token,
        accountAddress: account.getAddress().toString(),
      })
      const events = await source.listWithdrawals(1, (await source.headBlock()) + 1)
      return events.flatMap(({ sky }) =>
        sky
          ? [
              {
                direction: sky.route === savingsRoute("in") ? ("in" as const) : ("out" as const),
                factory: sky.factory,
                nonce: sky.nonce,
                recipientCommitment: sky.recipientCommitment,
              },
            ]
          : [],
      )
    },

    // Mirrors v5's `frozenSourceSummary`, and also sums what the waiting deposits hold.
    async frozenSummary({ tuple, depositDescriptors }) {
      await registerClaimFpc(tuple)
      const portal = portalOf(tuple)
      if (!(await portal.isFrozen())) return undefined
      await syncSourcePxe({
        node: wallet.node,
        pxe: wallet.pxe,
        rollupVersion: await portal.getRollupVersion(),
      })
      const tokenService = await TokenService.create(
        wallet,
        account,
        AztecAddress.fromStringUnsafe(tuple.l2Token),
      )
      const [notes, deposits] = await Promise.all([
        readRefundableFrozenNotes({
          portal,
          token: await tokenService.getTokenContract(),
          node: wallet.node,
          owner: account.getAddress(),
          resolveSpendMetadata: await account.makeSpendMetadataResolver(),
        }),
        readRefundableFrozenDeposits({
          portal,
          inbox: await depositInbox(client as unknown as ViemClient, portal),
          node: wallet.node,
          depositMetadata: await (
            await account.makeDepositSpendMetadataResolver()
          )(account.getAddress()),
          descriptors: await depositDescriptors(),
        }),
      ])
      let ready = 0
      let waiting = 0
      let waitingAmount = 0n
      for (const deposit of deposits) {
        if (!deposit.waits) {
          ready++
          continue
        }
        waiting++
        waitingAmount += BigInt(deposit.descriptor.amount)
      }
      return {
        notes: notes.reduce((sum, { note }) => sum + note.amount.toBigInt(), 0n).toString(),
        deposits: ready,
        waiting,
        waitingAmount: waitingAmount.toString(),
      }
    },

    async refundRuntime({ tuple, tipRecipient, depositDescriptors }) {
      if (!tuple.plainWithdrawalExecutor)
        throw new Error("The frozen source has no withdrawal executor")
      await registerClaimFpc(tuple)
      const portal = portalOf(tuple)
      const teeSigner = await loadTeeSigner(
        tuple.enclaveUrl,
        portal.address.toString() as never,
        client as never,
      )
      const [info, tokenService, inbox] = await Promise.all([
        wallet.node.getNodeInfo(),
        TokenService.create(
          wallet,
          account,
          AztecAddress.fromStringUnsafe(tuple.l2Token),
          teeSigner,
        ),
        portal.getInbox(),
      ])
      const underlying = (await portal.getUnderlying()).toString() as Address
      const executor = tuple.plainWithdrawalExecutor as Address
      const abi = parseAbi([
        "function ASSET() view returns (address)",
        "function PORTAL() view returns (address)",
        "function SUSDS() view returns (address)",
        "function convertToAssets(uint256) view returns (uint256)",
        "function convertToShares(uint256) view returns (uint256)",
      ])
      const asset = await client.readContract({ address: executor, abi, functionName: "ASSET" })
      const sky = asset.toLowerCase() !== underlying.toLowerCase()
      if (sky) {
        const [boundPortal, vault] = await Promise.all([
          client.readContract({ address: executor, abi, functionName: "PORTAL" }),
          client.readContract({ address: executor, abi, functionName: "SUSDS" }),
        ])
        if (
          boundPortal.toLowerCase() !== tuple.portal.toLowerCase() ||
          vault.toLowerCase() !== underlying.toLowerCase()
        )
          throw new Error("Sky refund executor does not match its source portal and vault")
      }
      const fundingAmount = (amount: bigint) =>
        client.readContract({
          address: underlying,
          abi,
          functionName: "convertToAssets",
          args: [amount],
        })
      const sourceAmount = async (amount: bigint) => {
        const shares = await client.readContract({
          address: underlying,
          abi,
          functionName: "convertToShares",
          args: [amount],
        })
        return (await fundingAmount(shares)) >= amount ? shares : shares + 1n
      }
      return plainRuntime(
        new FrozenRefundMigrationRuntime({
          node: wallet.node,
          pxe: wallet.pxe,
          token: await tokenService.getTokenContract(),
          portal,
          inbox: new InboxContract(client as unknown as ViemClient, inbox),
          rollup: info.l1ContractAddresses.rollupAddress.toString() as Address,
          rollupVersion: BigInt(info.rollupVersion),
          owner: await passkeyRefundOwner(wallet, account),
          resolveSpendMetadata: await account.makeSpendMetadataResolver(),
          depositMetadata: await (
            await account.makeDepositSpendMetadataResolver()
          )(account.getAddress()),
          depositDescriptors,
          teeSigner,
          executor: EthAddress.fromString(tuple.plainWithdrawalExecutor),
          ...(sky
            ? { payoutAsset: EthAddress.fromString(asset), payoutAmount: fundingAmount }
            : {}),
          withdrawalSubsidy: tuple.withdrawalSubsidy
            ? EthAddress.fromString(tuple.withdrawalSubsidy)
            : undefined,
          tipRecipient: EthAddress.fromString(tipRecipient),
        }),
        sky ? { fundingAmount, sourceAmount } : undefined,
      )
    },
  }
}

// A copy of v5's unexported `depositInbox` in FrozenRefundMigrationRuntime.ts.
async function depositInbox(client: ViemClient, portal: OxidePortalContract) {
  return new InboxContract(client, await portal.getInbox())
}

function plainRuntime(
  runtime: FrozenRefundMigrationRuntime,
  conversion?: {
    fundingAmount(amount: bigint): Promise<bigint>
    sourceAmount(amount: bigint): Promise<bigint>
  },
): SourceRefundRuntime {
  return {
    identity: runtime.identity,
    ...(conversion && {
      fundingAmount: async (amount: string) =>
        String(await conversion.fundingAmount(BigInt(amount))),
      sourceAmount: async (amount: string) => String(await conversion.sourceAmount(BigInt(amount))),
    }),
    validate: (destinationAsset) => runtime.validate(destinationAsset as Address),
    candidates: async (opts) => {
      const read = await runtime.candidates(opts)
      return { ...read, maxBatchAmount: read.maxBatchAmount.toString() }
    },
    build: async (selection, recipient, relayerTip) => {
      const built = await runtime.build(selection, recipient as Address, BigInt(relayerTip))
      return {
        amount: built.amount.toString(),
        operation: {
          target: built.operation.target.toString(),
          payoutToken: built.operation.payoutToken.toString(),
          calldata: `0x${built.operation.calldata.toString("hex")}`,
        },
      }
    },
    refunded: (ids) => runtime.refunded(ids),
  }
}

void ({ protocol, aztecVersion, accountAddress, open } satisfies SourceGenerationModule)
