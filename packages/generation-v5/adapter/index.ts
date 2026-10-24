// The v5 source generation. Built inside a checkout of the pinned v5 wallet commit (see
// scripts/build.mjs), so every import below resolves to that commit's packages.
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { InboxContract } from "@aztec/ethereum/contracts"
import type { ViemClient } from "@aztec/ethereum/types"
import { createLogger } from "@aztec/foundation/log"
import { deriveMasterNullifierHidingSecretKey } from "@aztec/stdlib/keys"
import { TxHash } from "@aztec/stdlib/tx"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractServiceConfig, OxideEnvTuple } from "@obsidion/core/types"
import {
  creatorLinksFromRows,
  deploymentScanRange,
  deriveRefundableSipaSources,
  rebuildPaylinks,
  rebuildWithdrawals,
  savingsRoute,
  SIPADepositStore,
  syncSipaDeposits,
  type IStorageAdapter,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import {
  computeStealthRecipientHash,
  createWithdrawEventSource,
  ContractService,
  createNode,
  createTransferEventSource,
  discoverFrozenEscrows,
  encodePaylinkInline,
  fetchSipaEvents,
  fetchWithdrawalsWithIds,
  FrozenRefundMigrationRuntime,
  getBroadcasterArtifact,
  loadTeeSigner,
  Network,
  ObsidionAccountContractManager,
  ObsidionWallet,
  PaylinkService,
  passkeyRefundOwner,
  readRefundableEscrowNotes,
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
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem"
import { foundry, mainnet, sepolia } from "viem/chains"
import { sipaFundingTokens } from "../src/features/deposit/loadDepositFacts"
import { createPxeStore } from "../src/platform/storage/createPxeStore"
import {
  SOURCE_GENERATION_PROTOCOL,
  type SourceGenerationModule,
  type SourceGenerationOpenParams,
  type SourceExecutorCall,
  type SourceGenerationSession,
  type SourcePaylinkRows,
  type SourceRefundRuntime,
  type SourceSipaScan,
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

/** Storage for records read once and handed over: nothing of the source persists in this bundle. */
function memoryStorage(): IStorageAdapter {
  const items = new Map<string, string>()
  return {
    getItem: async (key) => items.get(key) ?? null,
    setItem: async (key, value) => void items.set(key, value),
    removeItem: async (key) => void items.delete(key),
    clear: async () => items.clear(),
  }
}

/** The portal binding reads the chain id from its client, as the v5 wallet's `l1ChainFor` gives it. */
const l1Chain = (id: number): Chain =>
  [mainnet, sepolia, foundry].find((chain) => chain.id === id) ?? {
    ...foundry,
    id,
    name: `Chain ${id}`,
  }

export const open: SourceGenerationModule["open"] = async (params) => {
  const node = createNode(params.nodeUrl, params.nodeApiKey)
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
  return session({
    wallet,
    account,
    client,
    network: params.network,
    l1ChainId: params.l1ChainId,
    masterSecret: Fr.fromString(params.account.secretKey),
    rollupAddress: rollupAddress.toString(),
  })
}

function session(o: {
  wallet: ObsidionWallet
  account: ObsidionAccount
  client: PublicClient
  network: string
  l1ChainId: number
  masterSecret: Fr
  rollupAddress: string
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
  // Registers what the deployment's `SIPA` events are tagged with, and the token that holds them.
  const prepareSipaScan = async ({ tuple, resolverL2Addresses }: SourceSipaScan) => {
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
    await TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(tuple.l2Token))
  }
  // The account's payment link escrows on the source, found as v5's `sourceFrozenEscrows` finds them.
  const escrows = async (tuple: OxideEnvTuple, paylinkRows: SourcePaylinkRows) => {
    const tokenService = await TokenService.create(
      wallet,
      account,
      AztecAddress.fromStringUnsafe(tuple.l2Token),
    )
    const contractService = ContractService.getInstance()
    return discoverFrozenEscrows({
      paylinkService: new PaylinkService(wallet, account, tokenService, contractService),
      escrows: { wallet, contractService },
      events: createTransferEventSource({
        wallet,
        tokenAddress: tuple.l2Token,
        accountAddress: account.getAddress().toString(),
      }),
      account: account.getAddress(),
      masterSecret: o.masterSecret,
      hints: await creatorLinksFromRows((await paylinkRows()) as Transaction[]),
    })
  }
  return {
    address: account.getAddress().toString(),
    rollupAddress: o.rollupAddress,

    async transfers({ tuple }) {
      await registerClaimFpc(tuple)
      // Registers the token, whose events these are, in this PXE.
      await TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(tuple.l2Token))
      const source = createTransferEventSource({
        wallet,
        tokenAddress: tuple.l2Token,
        accountAddress: account.getAddress().toString(),
      })
      const events = await source.listIncoming(1, (await source.headBlock()) + 1)
      const times = new Map<number, number>()
      for (const { blockNumber } of events) {
        if (times.has(blockNumber)) continue
        const ms = await source.blockTimestampMs(blockNumber)
        if (ms === undefined) throw new Error(`block ${blockNumber} time unavailable`)
        times.set(blockNumber, ms)
      }
      return events.map(({ paylinkCreated: _created, paylinkPayout: _payout, ...plain }) => ({
        ...plain,
        timestampMs: times.get(plain.blockNumber)!,
      }))
    },

    async balance({ tuple }) {
      await registerClaimFpc(tuple)
      const token = AztecAddress.fromStringUnsafe(tuple.l2Token)
      return (await (await TokenService.create(wallet, account, token)).getBalance()).toString()
    },

    async paylinks({ tuple, store, cursor, linkBase }) {
      await registerClaimFpc(tuple)
      const accountAddress = account.getAddress().toString()
      const tokenService = await TokenService.create(
        wallet,
        account,
        AztecAddress.fromStringUnsafe(tuple.l2Token),
      )
      const token = await tokenService.fetchTokenInformation()
      const contractService = ContractService.getInstance()
      const created = await rebuildPaylinks({
        source: createTransferEventSource({
          wallet,
          tokenAddress: tuple.l2Token,
          accountAddress,
          contractService,
        }),
        storage: cursor,
        accountAddress,
        masterSecret: o.masterSecret,
        networkId: o.rollupAddress,
        // One cursor per token: two tokens on one source rollup must each start at block 1.
        endpointScope: tuple.l2Token.toLowerCase(),
        paylinkService: new PaylinkService(wallet, account, tokenService, contractService),
        // ponytail: the share URL opens in the destination wallet, which cannot claim a source link;
        // the row carries it as the imported rows do.
        linkFor: (params) => `${linkBase}${encodePaylinkInline(params)}`,
        store: store as never,
        token: { address: tuple.l2Token, symbol: token.symbol, decimals: token.decimals },
      })
      return created.length
    },

    async withdrawals({ tuple }) {
      await registerClaimFpc(tuple)
      const tokenService = await TokenService.create(
        wallet,
        account,
        AztecAddress.fromStringUnsafe(tuple.l2Token),
      )
      const token = await tokenService.fetchTokenInformation()
      const records: WithdrawalRecord[] = []
      const rebuilt = await rebuildWithdrawals({
        source: createWithdrawEventSource({
          wallet,
          tokenAddress: tuple.l2Token,
          accountAddress: account.getAddress().toString(),
        }),
        store: {
          load: async () => {},
          getByL2TxHash: (txHash) =>
            records.find((r) => r.l2TxHash?.toLowerCase() === txHash.toLowerCase()) ?? null,
          create: async (record) => {
            records.push(record)
            return record
          },
        },
        tokenSymbol: token.symbol,
        // ponytail: a source burn names no executor or fee, so its record shows none.
        deployment: { portal: tuple.portal as Hex, l2Token: tuple.l2Token },
      })
      const portal = {
        l1Portal: tuple.portal as Hex,
        l2Portal: tuple.l2Token,
        rollupVersion: BigInt(tuple.rollupVersion),
        l1ChainId: BigInt(o.l1ChainId),
      }
      return Promise.all(
        rebuilt.map(async (record) => {
          const { withdrawals } = await fetchWithdrawalsWithIds(
            wallet.node,
            TxHash.fromString(record.l2TxHash!),
            portal,
          )
          const withdrawalId = withdrawals[0]?.withdrawalId.toString() as Hex | undefined
          return withdrawalId ? { ...record, withdrawalId } : record
        }),
      )
    },

    async deposits(scan) {
      await prepareSipaScan(scan)
      const { tuple } = scan
      const token = {
        address: tuple.token as Address,
        symbol: scan.token.symbol,
        decimals: scan.token.decimals,
      }
      // `get` keeps one store for the page; this read gets its own.
      const store = new (SIPADepositStore as unknown as new (
        s: IStorageAdapter,
      ) => SIPADepositStore)(memoryStorage())
      // ponytail: no registration schedule or funding cut: only settled records leave here, and
      // those price nothing.
      const result = await syncSipaDeposits({
        publicClient: client,
        node: wallet.node as never,
        wallet,
        store,
        tuple,
        recipient: account.getAddress(),
        stealthPublicKey: {
          x: BigInt(scan.stealthPublicKey.x),
          y: BigInt(scan.stealthPublicKey.y),
        },
        masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(o.masterSecret),
        recoveryAccount: scan.recoveryAccount as Address | undefined,
        token,
        fundingTokens: sipaFundingTokens(o.network as Network, token),
        l1ChainId: o.l1ChainId,
        historyStartBlock: async (head) =>
          (
            await deploymentScanRange(client, tuple, head)
          ).fromBlock,
      })
      // A pass that read short is no history: the destination keeps no marker and reads again.
      if (result.failed > 0) throw new Error(`${result.failed} source deposits could not be read`)
      return store.list()
    },

    async sipaSources(scan) {
      await prepareSipaScan(scan)
      const token = AztecAddress.fromStringUnsafe(scan.tuple.l2Token)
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
        tuple: scan.tuple,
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
    async frozenSummary({ tuple, depositDescriptors, paylinkRows }) {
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
      const token = await tokenService.getTokenContract()
      const [notes, links, deposits] = await Promise.all([
        readRefundableFrozenNotes({
          portal,
          token,
          node: wallet.node,
          owner: account.getAddress(),
          resolveSpendMetadata: await account.makeSpendMetadataResolver(),
        }),
        readRefundableEscrowNotes({
          portal,
          token,
          node: wallet.node,
          escrows: await escrows(tuple, paylinkRows),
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
        links: links.reduce((sum, { note }) => sum + note.amount.toBigInt(), 0n).toString(),
        deposits: ready,
        waiting,
        waitingAmount: waitingAmount.toString(),
      }
    },

    async refundRuntime({ tuple, tipRecipient, depositDescriptors, paylinkRows }) {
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
          escrows: () => escrows(tuple, paylinkRows),
          teeSigner,
          executor: EthAddress.fromString(tuple.plainWithdrawalExecutor),
          withdrawalSubsidy: tuple.withdrawalSubsidy
            ? EthAddress.fromString(tuple.withdrawalSubsidy)
            : undefined,
          tipRecipient: EthAddress.fromString(tipRecipient),
        }),
      )
    },
  }
}

// A copy of v5's unexported `depositInbox` in FrozenRefundMigrationRuntime.ts.
async function depositInbox(client: ViemClient, portal: OxidePortalContract) {
  return new InboxContract(client, await portal.getInbox())
}

/** The v5 runtime's executor call: an executor and its payloads, as v5's portal encodes them. */
interface V5ExecutorCall {
  executor: EthAddress
  userPayload: Buffer
  relayerPayload: Buffer
}

/**
 * The v5 runtime builds each refund's executor call in its private `executorCall`: the call of the
 * source's plain withdrawal executor. The host selects the call now, so `build` runs on a view of
 * the runtime whose `executorCall` gives the host's call. The view reads the runtime's state
 * through its prototype, and one build's call never reaches another build.
 */
type ExecutorCallOf = (recipient: Address, relayerTip: bigint) => V5ExecutorCall

function executorCallOf(runtime: FrozenRefundMigrationRuntime): ExecutorCallOf {
  const method = (runtime as unknown as { executorCall?: ExecutorCallOf }).executorCall
  if (typeof method !== "function")
    throw new Error("The v5 refund runtime has no executor call to replace")
  return method.bind(runtime)
}

const HEX = /^0x(?:[0-9a-fA-F]{2})*$/

const hex = (bytes: Buffer) => `0x${bytes.toString("hex")}`

function fromHex(value: string, name: string): Buffer {
  if (!HEX.test(value)) throw new Error(`The executor call's ${name} is not hex`)
  return Buffer.from(value.slice(2), "hex")
}

function v5ExecutorCall(call: SourceExecutorCall): V5ExecutorCall {
  return {
    executor: EthAddress.fromString(call.executor),
    userPayload: fromHex(call.userPayload, "user payload"),
    relayerPayload: fromHex(call.relayerPayload, "relayer payload"),
  }
}

function plainRuntime(runtime: FrozenRefundMigrationRuntime): SourceRefundRuntime {
  const plainCall = executorCallOf(runtime)
  return {
    identity: runtime.identity,
    validate: (destinationAsset) => runtime.validate(destinationAsset as Address),
    candidates: async (opts) => {
      const { waiting, maxBatchAmount, ...read } = await runtime.candidates(opts)
      return {
        ...read,
        maxBatchAmount: maxBatchAmount.toString(),
        ...(waiting === undefined ? {} : { waiting: waiting.toString() }),
      }
    },
    plainExecutorCall: async (recipient, relayerTip) => {
      const call = plainCall(recipient as Address, BigInt(relayerTip))
      return {
        executor: call.executor.toString(),
        userPayload: hex(call.userPayload),
        relayerPayload: hex(call.relayerPayload),
      }
    },
    build: async (selection, executorCall) => {
      const call = v5ExecutorCall(executorCall)
      const view: FrozenRefundMigrationRuntime = Object.create(runtime, {
        executorCall: { value: (() => call) satisfies ExecutorCallOf },
      })
      // The tip is in the host's user payload. The host checks that the amount covers it.
      const built = await runtime.build.call(
        view,
        selection,
        call.executor.toString() as Address,
        0n,
      )
      return {
        amount: built.amount.toString(),
        operation: {
          target: built.operation.target.toString(),
          payoutToken: built.operation.payoutToken.toString(),
          calldata: hex(built.operation.calldata),
        },
      }
    },
    refunded: (ids) => runtime.refunded(ids),
  }
}

void ({ protocol, aztecVersion, accountAddress, open } satisfies SourceGenerationModule)
