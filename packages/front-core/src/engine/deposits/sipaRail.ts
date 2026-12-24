/**
 * What every part of the browser's SIPA rail reads: the pinned deployment, its table's rows, the
 * account's SIPA keys, the PXE's SIPA discovery setup and the resolver's deployments.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  BroadcasterContract,
  ContractService,
  DEFAULT_CONTRACTS,
  predictAccountAddressLocally,
  readDeploymentTable,
  sipaNullifierHidingKey,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import {
  deriveBootstrapKey,
  deriveSelfSipaKey,
  deriveStealthKey,
} from "../../oxide/oxideAccountKeys"
import { keyedService, service, type KeyedService, type Service } from "../runtime/service"
import { readResolverDeployments, type ResolverDeployment } from "../../oxide/resolverPayments"
import { setupSipaDiscovery } from "../../oxide/sipaDiscovery"
import {
  sipaRowFundingTokens,
  sipaRows,
  verifiedSipaSet,
  type SipaRow,
  type SipaSetRows,
} from "../../oxide/sipaRows"
import type { QueryFactory } from "../runtime/query"
import { tokenMetadata } from "./depositTokens"
import { WalletError } from "../errors"
import { l1PublicClient, type PageChainConfig, type PageChainCore } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"
import { selectVerifiedRoutes } from "../verified/verifiedRoutes"
import type { VerifiedPage } from "../verified/verifiedCredential"

/** What the rail reads of the page. */
export interface SipaRailPage {
  config: Pick<PageChainConfig, "l1ChainId" | "l1Chain" | "l1RpcUrl">
  chain: PageChainCore
}

/** The pinned deployment's token, which every self-derived address names before it is funded. */
export async function pinnedToken(
  page: SipaRailPage,
  tuple: OxideEnvTuple,
): Promise<{ address: Address; symbol: string; decimals: number }> {
  const address = requireTupleField(tuple, "token") as Address
  return { address, ...(await tokenMetadata(page, address)) }
}

/** The pinned table's rows the pipeline claims through, each token's metadata read off L1. */
export async function railRows({ config, chain }: SipaRailPage): Promise<SipaRow[]> {
  const table = await chain.deploymentTable.read()
  return sipaRows(table, config.l1ChainId, (token) => tokenMetadata({ chain }, token))
}

/**
 * The verified SIPA set over the pinned `tuple`, and the rows its sweeps settle on: the deployment's
 * own table's row for the token, keyed by the verified factory. Undefined while no bridge takes
 * verified deposits or the table routes no token for that factory.
 */
export async function verifiedRail(
  page: SipaRailPage & Pick<VerifiedPage, "config">,
  tuple: OxideEnvTuple,
): Promise<SipaSetRows | undefined> {
  const { deployment } = await page.chain.oxideDeployment.read()
  const route = selectVerifiedRoutes(deployment, page.config.features.verifiedDeposits)
  if (!route) return undefined
  const table = await readDeploymentTable(l1PublicClient(page.config), {
    ...deployment,
    sipaGeneration: {
      depositSIPAFactory: route.sipaFactory,
      depositSIPAImplementation: route.depositImplementation,
      forwardingTable: route.forwardingTable,
    },
    bridges: [route.bridge],
  })
  const rows = await sipaRows(table, page.config.l1ChainId, (token) => tokenMetadata(page, token))
  if (!rows.length) return undefined
  // A verified SIPA swaps nothing.
  return {
    tuple: verifiedSipaSet(tuple, route),
    rows: rows.map((row) => ({ ...row, swapped: [] })),
    depositLimit: BigInt(route.bridge.verification.depositLimit),
  }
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
  page: SipaRailPage,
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
  { config, chain }: SipaRailPage,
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
      const address = requireTupleField(tuple, "l2Broadcaster")
      // The broadcaster's artifact is read beside the setup, which reads it only on a first run.
      const [, artifact] = await Promise.all([
        setupSipaDiscovery({
          artifactFor: (at) => chain.broadcasterArtifact(wallet, at),
          pxe: wallet.pxe as never,
          node: wallet.node as never,
          scans: chain.scans,
          publicClient: l1PublicClient(config),
          tuple,
          sponsorFpc,
        }),
        chain.broadcasterArtifact(wallet, address),
      ])
      // `.at()` registers the contract in the PXE, so it is built once per wallet.
      const broadcaster = BroadcasterContract.at(
        AztecAddress.fromStringUnsafe(address),
        artifact,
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
  const { config, chain } = page
  return query<[SipaKeys], ResolverDeployment[]>("resolverDeployments", {
    load: async (keys) => {
      const tuple = await chain.oxideTuple.read()
      const [meta, rows] = await Promise.all([pinnedToken(page, tuple), railRows(page)])
      return readResolverDeployments({
        publicClient: l1PublicClient(config),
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
