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
import { sipaRowFundingTokens, sipaRows, type SipaRow } from "../../oxide/sipaRows"
import type { QueryFactory } from "../runtime/query"
import { tokenMetadata } from "./depositTokens"
import { WalletError } from "../errors"
import { l1PublicClient, type PageChainConfig, type PageChainCore } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"

export interface SipaRailPage {
  config: Pick<PageChainConfig, "l1ChainId" | "l1Chain" | "l1RpcUrl">
  chain: PageChainCore
}

export async function pinnedToken(
  page: SipaRailPage,
  tuple: OxideEnvTuple,
): Promise<{ address: Address; symbol: string; decimals: number }> {
  const address = requireTupleField(tuple, "token") as Address
  return { address, ...(await tokenMetadata(page, address)) }
}

export async function railRows({ config, chain }: SipaRailPage): Promise<SipaRow[]> {
  const table = await chain.deploymentTable.read()
  return sipaRows(table, config.l1ChainId, (token) => tokenMetadata({ chain }, token))
}

export interface SipaKeys {
  account: ObsidionAccount
  recipient: AztecAddress
  msk: Fr
  stealthKey: ReturnType<typeof deriveStealthKey>
  nullifierHidingKey: GrumpkinScalar
  recoveryAccount: Address
  toString(): string
}

export const windowKeys = ({ stealthKey, msk, recipient }: SipaKeys) => ({
  stealthScalar: stealthKey.scalar,
  selfSipaKey: deriveSelfSipaKey(msk),
  recipient,
})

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

export interface SipaDiscovery {
  broadcaster: BroadcasterContract
}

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
      const broadcaster = BroadcasterContract.at(
        AztecAddress.fromStringUnsafe(address),
        artifact,
        wallet as never,
      )
      return { broadcaster }
    },
  )
}

const RESOLVER_DEPLOYMENTS_TTL_MS = 15 * 60_000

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
