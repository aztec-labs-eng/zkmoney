import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { PXECreationOptions } from "@aztec-labs/pxe/client/lazy"
import {
  InsufficientBalanceError,
  InvalidAddressError,
  UnsupportedAssetError,
  UnsupportedChainError,
  type AssetAmount,
  type AssetId,
  type CreatePluginFn,
  type Host,
  type PluginInstance,
  type PublicOperation,
  type Kind,
} from "@kohaku-eth/plugins"
import {
  fetchConfigProfile,
  resolveVersion,
  toContractServiceConfig,
} from "@obsidion/config-client"
import { l1ChainIdForNetwork } from "@obsidion/core/constants"
import { loadOxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createSipaDeposits,
  deriveBootstrapKey,
  openDatabase,
  portalTokenImmutables,
  resolveTagViaRegistry,
  sipaRows,
  type SipaRow,
} from "@obsidion/front-core/headless"
import {
  ContractService,
  Network,
  ObsidionWallet,
  TokenService,
  loadTeeSigner,
  predictAccountAddressLocally,
  readDeploymentTable,
  resolveSipaAddress,
  type ContractName,
  type IContractServiceStorage,
  type ObsidionAccount,
} from "@obsidion/sdk"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import {
  encodeFunctionData,
  erc20Abi,
  isAddress,
  isAddressEqual,
  type Address,
  type Chain,
  type PublicClient,
} from "viem"
import { mainnet, sepolia } from "viem/chains"
import { assetIdOf, rowOf, shieldRouteOf } from "./assets"
import { deferringNode } from "./deferredSubmit"
import type { ZkMoneyAccountSource } from "./account"
import { depositSync, kohakuDatabaseBackend } from "./deposits"
import { KohakuKvStore } from "./kvStore"
import { hostL1Client, hostNodeClient } from "./network"
import { announceSelfSipa } from "./selfSipa"
import type { ZkMoneySponsorship } from "./sponsorship"
import {
  prepareTransferTx,
  prepareUnshieldTx,
  type ZkMoneyPrivateOperation,
} from "./privateOperations"

export interface ZkMoneyPluginParams {
  /** The zk.money config profile, e.g. `https://cdn.zk.money/profiles/v6/current.json`. */
  profileUrl: string
  /** Sent on every node request, for a node behind an API gateway. */
  nodeApiKey?: string
  /**
   * The TEE fleet's `/rpc` URL that co-signs an unshield. Defaults to the pinned deployment's. The
   * signer pins only an enclave that the portal's TeeRegistry holds, so another host can proxy or
   * mirror the fleet but cannot bring another key.
   */
  enclaveUrl?: string
  /** The account the instance acts for: `passkeyAccount`, `keystoreAccount` or the wallet's own. */
  account: ZkMoneyAccountSource
  /**
   * Who pays the account's L2 txs: `claimFpcSponsorship()` for an account with a zk.money name,
   * else a fee payment method such as `sponsoredFpcSponsorship()` on testnet.
   */
  sponsorship: ZkMoneySponsorship
  /** bb.js options for the PXE's prover. */
  prover?: PXECreationOptions["proverOrOptions"]
  /** Off only where the node takes unproven txs (a sandbox). */
  proverEnabled?: boolean
}

/** An L1 call the wallet signs and sends. */
export type ZkMoneyPublicOperation = Kind<
  "publicOperation",
  {
    txns: { to: Address; data: `0x${string}`; value: bigint }[]
    /** The SIPA the deposit pays; Oxide's relayer sweeps it into the recipient's balance. */
    depositAddress: Address
  }
>

/**
 * A zk.money name (`alice` or `alice.<domain>`), or an Aztec address. A shield takes a name, which
 * the deployment's resolver turns into a deposit address, or the account's own address. A transfer
 * takes any Aztec account, or a name, which the Registry turns into its account.
 */
export type ZkMoneyAccountId = string

export type ZkMoneyInstance = PluginInstance<
  ZkMoneyAccountId,
  {
    features: { prepareShield: true; prepareTransfer: true; prepareUnshield: true }
    privateOp: ZkMoneyPrivateOperation
    publicOp: ZkMoneyPublicOperation & PublicOperation
  }
> & {
  /** Persists every store write made so far. */
  flush(): Promise<void>
}

const CHAINS: Record<number, Chain> = { 1: mainnet, 11155111: sepolia }

/** Contract artifacts for this session: every address comes from the config profile, so none persist. */
function artifactMemo(): IContractServiceStorage {
  const cache = new Map<ContractName, Promise<ContractArtifact>>()
  return {
    getArtifactCache: () => cache,
    setArtifactCache: (name, artifact) => void cache.set(name, artifact),
  }
}

interface Tokens {
  wallet: ObsidionWallet
  account: ObsidionAccount
  tokens: Map<string, Promise<TokenService>>
}

interface Session extends Tokens {
  network: Network
  manifestUrl: string
  /** Each bridge of the pinned deployment, by its L2 token. */
  bridges: Map<string, OxideEnvTuple>
  msk: Fr
  recoveryAccount: Address
  l1ChainId: number
  tuple: OxideEnvTuple
  table: Awaited<ReturnType<typeof readDeploymentTable>>
  rows: SipaRow[]
  caps: Map<string, bigint>
  l1: PublicClient
  store: KohakuKvStore
  deferring: ReturnType<typeof deferringNode>
  sync: ReturnType<typeof depositSync>
}

/** The token service of `l2Token`, built once; building it registers the token in the PXE. */
function tokenOf(s: Tokens, l2Token: string): Promise<TokenService> {
  const key = l2Token.toLowerCase()
  let token = s.tokens.get(key)
  if (!token) {
    token = TokenService.create(s.wallet, s.account, AztecAddress.fromStringUnsafe(l2Token))
    token.catch(() => s.tokens.delete(key))
    s.tokens.set(key, token)
  }
  return token
}

export const createZkMoneyPlugin: CreatePluginFn<ZkMoneyInstance, ZkMoneyPluginParams> = (
  host: Host,
  params: ZkMoneyPluginParams,
) => {
  const fetchImpl = host.network.fetch.bind(host.network) as typeof fetch
  let opened: Promise<Session> | undefined

  const open = async (): Promise<Session> => {
    const profile = await fetchConfigProfile(params.profileUrl, { fetchImpl })
    const { version } = resolveVersion(profile)
    const network = profile.network as Network
    const l1ChainId = l1ChainIdForNetwork(network)
    const chainId = await host.provider.getChainId()
    if (Number(chainId) !== l1ChainId || !CHAINS[l1ChainId])
      throw new UnsupportedChainError(chainId)
    const l1 = hostL1Client(host.provider, host.network, CHAINS[l1ChainId])

    const { deployment, pinned } = await loadOxideDeployment({
      manifestUrl: version.oxide.manifestUrl,
      portal: version.oxide.portal,
      expectedGitSha: version.oxide.expectedGitSha,
      network,
      fetchImpl,
    })
    const tuple = pinned.tuple
    const table = await readDeploymentTable(l1, deployment)
    const caps = new Map(
      table.rows.map((row) => [row.bridge.portal.toLowerCase(), row.txAmountCap]),
    )
    const rows = await sipaRows(table, l1ChainId, async (token) => ({
      symbol: await l1.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
      decimals: await l1.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    }))

    const deferring = deferringNode(
      hostNodeClient(host.network, version.nodeUrl, params.nodeApiKey),
    )
    const store = await KohakuKvStore.open(host.storage, `zkmoney/${tuple.rollupVersion}`)
    const bridges = new Map(
      deployment.bridges.map(({ tuple }) => [tuple.l2Token.toLowerCase(), tuple]),
    )
    const wallet = await ObsidionWallet.create(
      deferring.node,
      { proverEnabled: params.proverEnabled ?? true, l1ChainId },
      { store, loggers: {}, ...(params.prover ? { proverOrOptions: params.prover } : {}) },
      {
        contractService: (node, pxe) =>
          new ContractService(artifactMemo(), node, pxe, network, {
            source: "profile",
            config: toContractServiceConfig(profile),
            fetchFunction: fetchImpl,
          }),
        tokenImmutables: async (token: AztecAddress) => {
          const bridge = bridges.get(token.toString().toLowerCase())
          if (!bridge) throw new Error(`no bridge in the pinned deployment holds token ${token}`)
          return portalTokenImmutables(
            new OxidePortalContract(l1, bridge.portal as Address),
            bridge.l2TokenImmutables,
          )
        },
      },
    )

    const { masterSecret: msk, signer } = await params.account.open()
    const account = await wallet.createObsidionAccount(msk, signer)
    const recoveryAccount = predictAccountAddressLocally(
      tuple.accountFactory as Address,
      deriveBootstrapKey(msk).address,
    )
    const tokens: Tokens = { wallet, account, tokens: new Map() }
    const db = openDatabase(kohakuDatabaseBackend(store, "zkmoney-wallet"))
    const sync = depositSync({
      db,
      records: createSipaDeposits({ db, account: true, now: Date.now }),
      wallet,
      account,
      msk,
      recoveryAccount,
      tuple,
      rows,
      txAmountCap: async (row) => caps.get(row.portal.toLowerCase()) ?? 0n,
      l1,
      l1ChainId,
      tokenFor: (l2Token) => tokenOf(tokens, l2Token),
    })
    // The deposit scan reads events on each row's token, which must be registered first.
    await Promise.all(rows.map((row) => tokenOf(tokens, row.l2Token)))
    return {
      ...tokens,
      network,
      manifestUrl: version.oxide.manifestUrl,
      bridges,
      msk,
      recoveryAccount,
      l1ChainId,
      tuple,
      table,
      rows,
      caps,
      l1,
      store,
      deferring,
      sync,
    }
  }

  const session = () => {
    opened ??= open().catch((e) => {
      opened = undefined
      throw e
    })
    return opened
  }

  const balanceOf = async (s: Session, row: SipaRow): Promise<bigint> =>
    (await tokenOf(s, row.l2Token)).getBalance()

  /** The row of `asset` once the account holds `asset.amount` of it. */
  const spendableRow = async (s: Session, asset: AssetAmount): Promise<SipaRow> => {
    const row = rowOf(s.rows, asset.asset)
    await s.sync()
    const available = await balanceOf(s, row)
    if (available < asset.amount) {
      throw new InsufficientBalanceError(asset.asset, asset.amount, available)
    }
    return row
  }

  /** The token service of `row`, with a signer from its bridge's TEE fleet. */
  const signingToken = async (s: Session, row: SipaRow): Promise<TokenService> => {
    const bridge = s.bridges.get(row.l2Token.toLowerCase())!
    const token = await tokenOf(s, row.l2Token)
    token.setTeeSigner(
      await loadTeeSigner(
        params.enclaveUrl ?? bridge.enclaveUrl,
        bridge.portal as Address,
        s.l1 as never,
      ),
    )
    return token
  }

  /** An Aztec address as is; a name through the Registry, to the account it is registered to. */
  const transferRecipientOf = async (s: Session, to: ZkMoneyAccountId): Promise<AztecAddress> => {
    if (/^0x[0-9a-f]{64}$/i.test(to)) return AztecAddress.fromStringUnsafe(to)
    const domain = `.${s.tuple.ensDomain}`
    const tag = to.toLowerCase().endsWith(domain) ? to.slice(0, -domain.length) : to
    if (tag.includes(".") || tag.startsWith("0x")) throw new InvalidAddressError(to)
    const record = await resolveTagViaRegistry(tag, {
      publicClient: s.l1,
      manifestUrl: s.manifestUrl,
      portal: s.tuple.portal,
      network: s.network,
      tuple: s.tuple,
    })
    if (record.status !== "resolved") throw new InvalidAddressError(to)
    return AztecAddress.fromStringUnsafe(record.l2Address)
  }

  /** A name resolves through the resolver; the account's own deposit address derives from its keys. */
  const depositAddressOf = async (s: Session, to?: ZkMoneyAccountId): Promise<Address> => {
    if (to === undefined || to.toLowerCase() === s.account.getAddress().toString().toLowerCase()) {
      return announceSelfSipa({ ...s, masterSecret: s.msk, sponsorship: params.sponsorship })
    }
    if (to.startsWith("0x")) throw new InvalidAddressError(to)
    if (!s.tuple.sipaResolver) throw new Error("the pinned deployment publishes no SIPA resolver")
    return resolveSipaAddress(
      s.l1,
      s.tuple.sipaResolver as Address,
      to.includes(".") ? to : `${to}.${s.tuple.ensDomain}`,
    )
  }

  return {
    instanceId: async () => (await session()).account.getAddress().toString(),

    async balance(assets?: AssetId[]): Promise<AssetAmount[]> {
      const s = await session()
      const rows = assets ? assets.map((asset) => rowOf(s.rows, asset)) : s.rows
      await s.sync()
      const amounts = await Promise.all(
        rows.map(async (row) => ({ asset: assetIdOf(row), amount: await balanceOf(s, row) })),
      )
      await s.store.flush()
      return amounts
    },

    async prepareShield(asset: AssetAmount, to?: ZkMoneyAccountId) {
      const s = await session()
      const { row, token } = shieldRouteOf(s.rows, asset.asset)
      const cap = s.caps.get(row.portal.toLowerCase())
      if (cap !== undefined && asset.amount > cap && isAddressEqual(token, row.token.address)) {
        throw new Error(`a deposit moves at most ${cap} of ${row.token.symbol}`)
      }
      const depositAddress = await depositAddressOf(s, to)
      return {
        __type: "publicOperation" as const,
        depositAddress,
        txns: [
          {
            to: token,
            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: "transfer",
              args: [depositAddress, asset.amount],
            }),
            value: 0n,
          },
        ],
      }
    },

    async prepareTransfer(asset: AssetAmount, to: ZkMoneyAccountId) {
      const s = await session()
      const recipient = await transferRecipientOf(s, to)
      const row = await spendableRow(s, asset)
      return prepareTransferTx(
        {
          deferring: s.deferring,
          wallet: s.wallet,
          token: await signingToken(s, row),
          account: s.account,
          sponsorship: params.sponsorship,
        },
        asset,
        recipient,
      )
    },

    async prepareUnshield(asset: AssetAmount, to: Address) {
      if (!isAddress(to)) throw new InvalidAddressError(to)
      const s = await session()
      if (rowOf(s.rows, asset.asset).l2Token.toLowerCase() !== s.tuple.l2Token.toLowerCase()) {
        throw new UnsupportedAssetError(asset.asset)
      }
      const row = await spendableRow(s, asset)
      return prepareUnshieldTx(
        {
          deferring: s.deferring,
          wallet: s.wallet,
          token: await signingToken(s, row),
          account: s.account,
          tuple: s.tuple,
          l1: s.l1,
          sponsorship: params.sponsorship,
        },
        asset,
        to,
      )
    },

    flush: async () => (await session()).store.flush(),
  }
}
