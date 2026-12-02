import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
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
  claimSponsorRail,
  portalTokenImmutables,
  sipaRows,
  type SipaRow,
} from "@obsidion/front-core/headless"
import {
  ContractService,
  Network,
  ObsidionWallet,
  RAIL_REGISTERED,
  TokenService,
  loadTeeSigner,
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
import { depositSync } from "./deposits"
import { KohakuKvStore } from "./kvStore"
import { hostL1Client, hostNodeClient } from "./network"
import {
  passkeySigner,
  unlockMasterSecret,
  type PasskeyPrompt,
  type ZkMoneyPasskey,
} from "./passkey"
import { prepareUnshieldTx, type ZkMoneyPrivateOperation } from "./unshield"

export interface ZkMoneyPluginParams {
  /** The zk.money config profile, e.g. `https://cdn.zk.money/profiles/v6/current.json`. */
  profileUrl: string
  /** Sent on every node request, for a node behind an API gateway. */
  nodeApiKey?: string
  passkey: ZkMoneyPasskey
  /** Prompts the passkey in the host's window. */
  prompt: PasskeyPrompt
  /** The account's registered name (`alice`), the recipient of a shield that names none. */
  name?: string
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

/** A zk.money name (`alice` or `alice.<domain>`), or the account's own Aztec address. */
export type ZkMoneyAccountId = string

export type ZkMoneyInstance = PluginInstance<
  ZkMoneyAccountId,
  {
    features: { prepareShield: true; prepareUnshield: true }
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
  tuple: OxideEnvTuple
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

    const msk = await unlockMasterSecret(params.prompt, params.passkey)
    const account = await wallet.createObsidionAccount(
      msk,
      passkeySigner(params.prompt, params.passkey),
    )
    const tokens: Tokens = { wallet, account, tokens: new Map() }
    const sync = depositSync({
      store,
      wallet,
      account,
      msk,
      tuple,
      rows,
      txAmountCap: async (row) => caps.get(row.portal.toLowerCase()) ?? 0n,
      l1,
      l1ChainId,
      tokenFor: (l2Token) => tokenOf(tokens, l2Token),
    })
    // The deposit scan reads events on each row's token, which must be registered first.
    await Promise.all(rows.map((row) => tokenOf(tokens, row.l2Token)))
    return { ...tokens, tuple, rows, caps, l1, store, deferring, sync }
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

  const recipientName = (s: Session, to?: ZkMoneyAccountId): string => {
    const own = s.account.getAddress().toString().toLowerCase()
    const name = to === undefined || to.toLowerCase() === own ? params.name : to
    if (!name || name.startsWith("0x")) throw new InvalidAddressError(to ?? "")
    return name.includes(".") ? name : `${name}.${s.tuple.ensDomain}`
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
      if (!s.tuple.sipaResolver) throw new Error("the pinned deployment publishes no SIPA resolver")
      const depositAddress = await resolveSipaAddress(
        s.l1,
        s.tuple.sipaResolver as Address,
        recipientName(s, to),
      )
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

    async prepareUnshield(asset: AssetAmount, to: Address) {
      if (!isAddress(to)) throw new InvalidAddressError(to)
      const s = await session()
      const row = rowOf(s.rows, asset.asset)
      if (row.l2Token.toLowerCase() !== s.tuple.l2Token.toLowerCase()) {
        throw new UnsupportedAssetError(asset.asset)
      }
      await s.sync()
      const available = await balanceOf(s, row)
      if (available < asset.amount) {
        throw new InsufficientBalanceError(asset.asset, asset.amount, available)
      }
      const token = await tokenOf(s, row.l2Token)
      token.setTeeSigner(
        await loadTeeSigner(s.tuple.enclaveUrl, s.tuple.portal as Address, s.l1 as never),
      )
      return prepareUnshieldTx(
        {
          deferring: s.deferring,
          token,
          account: s.account,
          tuple: s.tuple,
          l1: s.l1,
          sponsor: async () =>
            (
              await claimSponsorRail(
                { wallet: s.wallet, contractService: s.wallet.contractService },
                RAIL_REGISTERED,
              )
            ).sponsor,
        },
        asset,
        to,
      )
    },

    flush: async () => (await session()).store.flush(),
  }
}
