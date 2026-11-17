/**
 * What every part of the SIPA rail reads: the pinned deployment, its table's rows, the account's
 * SIPA keys, the PXE's SIPA discovery setup and the resolver's deployments.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import type { Address, PublicClient } from "viem"
import type { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  BroadcasterContract,
  ContractService,
  DEFAULT_CONTRACTS,
  getBroadcasterArtifact,
  predictAccountAddressLocally,
  resolveInstanceArtifact,
  sipaNullifierHidingKey,
  type createClassArtifactResolver,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { WalletError } from "../engine/errors"
import type { QueryFactory } from "../engine/query"
import { keyedService, service, type KeyedService, type Service } from "../engine/service"
import type { ChainFacts } from "./chainFacts"
import type { ChainReads } from "./chainReads"
import { deriveBootstrapKey, deriveSelfSipaKey, deriveStealthKey } from "./oxideAccountKeys"
import { requireTupleField } from "./oxideTupleField"
import { readResolverDeployments, type ResolverDeployment } from "./resolverPayments"
import { setupSipaDiscovery } from "./sipaDiscovery"
import { sipaRowFundingTokens, sipaRows, type SipaRow } from "./sipaRows"

/** What the rail reads of the page: its chain facts and reads, and the L1 its addresses live on. */
export interface SipaRailPage {
  config: { l1ChainId: number; network: Network }
  chain: Pick<ChainFacts, "oxideTuple" | "deploymentTable" | "tokenMetadata"> &
    Pick<ChainReads, "broadcasterArtifact" | "scans">
  /** A public client on that L1. */
  client(): PublicClient
}

/**
 * The broadcaster artifact of the instance at an address, through the profile's class catalog
 * `resolve`. `instance`: the broadcaster's on-chain instance when the caller already read it.
 */
export const broadcasterArtifactOf =
  (
    resolve: ReturnType<typeof createClassArtifactResolver> | undefined,
  ): ChainReads["broadcasterArtifact"] =>
  (wallet, address, instance) =>
    resolveInstanceArtifact(
      instance ? { getContract: async () => instance } : wallet.node,
      typeof address === "string" ? AztecAddress.fromStringUnsafe(address) : address,
      getBroadcasterArtifact,
      resolve,
    )

/** The pinned deployment's token, which every self-derived address names before it is funded. */
export async function pinnedToken(
  { chain }: Pick<SipaRailPage, "chain">,
  tuple: OxideEnvTuple,
): Promise<{ address: Address; symbol: string; decimals: number }> {
  const address = requireTupleField(tuple, "token") as Address
  return { address, ...(await chain.tokenMetadata(address).read()) }
}

/** The pinned table's rows the pipeline claims through, each token's metadata read off L1. */
export async function railRows({
  config,
  chain,
}: Pick<SipaRailPage, "config" | "chain">): Promise<SipaRow[]> {
  const table = await chain.deploymentTable.read()
  return sipaRows(table, config.l1ChainId, (token) => chain.tokenMetadata(token).read())
}

/** The unlocked account's keys the rail derives, observes and claims with. */
export interface SipaKeys {
  account: ObsidionAccount
  recipient: AztecAddress
  msk: Fr
  stealthKey: ReturnType<typeof deriveStealthKey>
  /** Keys the account's deposit nullifiers. */
  nullifierHidingKey: GrumpkinScalar
  /** The account the recovery commitment of every self-derived address binds. */
  recoveryAccount: Address
  /** The account's address: a query reads keys by it. */
  toString(): string
}

/** The keys the resolver's and the account's own address windows derive with. */
export const windowKeys = ({ stealthKey, msk, recipient }: SipaKeys) => ({
  stealthScalar: stealthKey.scalar,
  selfSipaKey: deriveSelfSipaKey(msk),
  recipient,
})

/** The account's SIPA keys, rebuilt with the account. */
export function openSipaKeys(
  page: Pick<SipaRailPage, "chain">,
  wallet: Service<ObsidionWallet>,
  account: Service<ObsidionAccount>,
  secretKey: () => Promise<Fr | null | undefined>,
): Service<SipaKeys> {
  return service(
    "sipaKeys",
    { from: [wallet, account], retry: { baseMs: 5_000, maxMs: 60_000 } },
    async ([, account]): Promise<SipaKeys> => {
      const msk = await secretKey()
      // The account unlocks only with the key, so it is held while the account is.
      if (!msk) throw new WalletError("account.unlockFailed", "no key for the SIPA keys")
      const tuple = await page.chain.oxideTuple.read()
      const recipient = account.getAddress()
      return {
        account,
        recipient,
        toString: () => recipient.toString(),
        msk,
        stealthKey: deriveStealthKey(msk),
        nullifierHidingKey: await sipaNullifierHidingKey(account),
        recoveryAccount: predictAccountAddressLocally(
          requireTupleField(tuple, "accountFactory") as Address,
          deriveBootstrapKey(msk).address,
        ),
      }
    },
  )
}

/** The PXE's SIPA discovery setup, and the broadcaster it registered. */
export interface SipaDiscovery {
  broadcaster: BroadcasterContract
}

/**
 * Registers the broadcaster contract, the resolver and the sponsor senders in the PXE. The tagging
 * pass needs their preimages to read this wallet's own `SIPA` events, so a broadcast needs it too.
 * Built once something asks for it.
 */
export function openSipaDiscovery(
  { config, chain, client }: SipaRailPage,
  wallet: Service<ObsidionWallet>,
  contractService: Service<ContractService>,
): KeyedService<[], SipaDiscovery> {
  return keyedService(
    "sipaDiscovery",
    { from: [wallet, contractService], retry: { baseMs: 5_000, maxMs: 300_000 } },
    async (_, [wallet, contractService]) => {
      const tuple = await chain.oxideTuple.read()
      const { address: sponsorFpc } = await contractService.getContractRecord(
        DEFAULT_CONTRACTS.claimFpc,
      )
      await setupSipaDiscovery({
        artifactFor: (address) => chain.broadcasterArtifact(wallet, address),
        pxe: wallet.pxe as never,
        node: wallet.node as never,
        scans: chain.scans,
        publicClient: client(),
        tuple,
        network: config.network,
        sponsorFpc,
      })
      const address = requireTupleField(tuple, "l2Broadcaster")
      // `.at()` registers the contract in the PXE, so it is built once per wallet.
      const broadcaster = BroadcasterContract.at(
        AztecAddress.fromStringUnsafe(address),
        await chain.broadcasterArtifact(wallet, address),
        wallet as never,
      )
      return { broadcaster }
    },
  )
}

/** How long one read of the resolver deployments serves the window. */
const RESOLVER_DEPLOYMENTS_TTL_MS = 15 * 60_000

/** The resolver's deployments for the account's keys, read again once stale or after a failure. */
export function resolverDeployments(query: QueryFactory, page: SipaRailPage) {
  const { chain } = page
  return query<[SipaKeys], ResolverDeployment[]>("resolverDeployments", {
    load: async (keys) => {
      const tuple = await chain.oxideTuple.read()
      const [meta, rows] = await Promise.all([pinnedToken(page, tuple), railRows(page)])
      return readResolverDeployments({
        publicClient: page.client(),
        sources: [
          {
            tuple,
            tokens: [
              meta,
              ...sipaRowFundingTokens(rows).filter(
                (t) => t.address.toLowerCase() !== meta.address.toLowerCase(),
              ),
            ],
          },
        ],
        recoveryAccount: keys.recoveryAccount,
        recipient: keys.recipient,
        stealthPublicKey: keys.stealthKey.publicKey,
      })
    },
    stale: RESOLVER_DEPLOYMENTS_TTL_MS,
  })
}

export type ResolverDeployments = ReturnType<typeof resolverDeployments>
