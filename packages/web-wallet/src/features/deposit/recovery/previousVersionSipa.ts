/**
 * Settings recovery for a deposit address the previous Aztec generation handed out. That
 * generation's bundle is loaded only when this browser's own retired databases lack the address.
 * The cutover's import carries settled deposits only, so the record is copied here in any phase.
 */
import { WalletError } from "@obsidion/core/errors"
import { isRetiredRollupSource } from "@obsidion/core/oxide"
import type { OxideEnvTuple, SourceGenerationSession } from "@obsidion/core/types"
import {
  deploymentScanRange,
  readyValue,
  retiredDatabaseOf,
  retiredSipaDeposit,
  type SipaDepositFields,
} from "@obsidion/front-core"
import { epochDay, readBlockTimeMs, readFundingTransfers } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { getConfig } from "../../../config/env"
import { getOtherManifestSources, getOxideTuple, l1PublicClient } from "../../../config/oxideTuple"
import type { Session } from "../../../session/session"
import type { WebAlphaAuthService } from "../../../platform/auth/WebAlphaAuthService"
import type { SourceRollupWallet } from "../../../platform/sourceRollupWallet"
import { webStorage } from "../../../platform/storage/WebStorageAdapter"
import { sourceChain } from "../../migration/historicTokenContext"
import { readSourceHistory } from "../../migration/sourceHistoryReplay"
import { sourceResolverKeys } from "../../migration/sourceSipaSources"
import copy from "./sipaRecovery.copy"

/**
 * When `token` first reached `sipa` on any deployment this wallet knows, in ms. Undefined when none
 * is seen or a read fails.
 */
export async function firstFundedAt(
  publicClient: PublicClient,
  sipa: Address,
  token: Address,
): Promise<number | undefined> {
  const config = getConfig()
  try {
    const [current, sources, head] = await Promise.all([
      getOxideTuple(config),
      getOtherManifestSources(config),
      publicClient.getBlockNumber({ cacheTime: 0 }),
    ])
    const starts = await Promise.all(
      [current, ...sources].map(
        async (tuple) => (await deploymentScanRange(publicClient, tuple, head)).fromBlock,
      ),
    )
    const from = starts.reduce((low, start) => (start < low ? start : low))
    const [first] = await readFundingTransfers(publicClient, token, sipa, from, head)
    return first && (await readBlockTimeMs(publicClient, first.blockNumber))
  } catch (error) {
    console.warn("[sipaRecovery] funding date read failed:", error)
    return undefined
  }
}

/**
 * The UTC days a resolver could have handed out an address funded on `fundedDay`, latest first. A
 * sender can pay long after resolving, but never before.
 */
export function resolverSearchDays(fundedDay: number, firstDay: number): number[] {
  const days: number[] = []
  for (let day = fundedDay; day >= firstDay; day--) days.push(day)
  return days
}

/** Copies `sipa`'s record from the previous generation into this rollup's store, when it has one. */
export async function findPreviousVersionDeposit(
  session: Session,
  sipa: Address,
  fundedAt: number | undefined,
): Promise<void> {
  // The lookup's account: a switch during it never writes into another account's store.
  const { sipaDeposits, wallet, account, auth, identity } = session
  if (!account) throw new Error(copy.signInToLookUp)
  const record =
    (await webStorage.readOtherDatabases((db) => retiredSipaDeposit(db, sipa))).find(Boolean) ??
    (await fromSourceGeneration(
      sipa,
      { wallet: await readyValue(wallet), account: await readyValue(account) },
      auth,
      identity.get().value?.handle,
      fundedAt,
    ))
  if (record) await sipaDeposits.adopt(record)
}

async function fromSourceGeneration(
  sipa: Address,
  active: SourceRollupWallet,
  auth: Pick<WebAlphaAuthService, "getSecretKey" | "sessionKeys">,
  handle: string | undefined,
  fundedAt: number | undefined,
): Promise<SipaDepositFields | null> {
  const config = getConfig()
  const masterSecret = await auth.getSecretKey()
  if (!masterSecret) throw new WalletError("account.unlockWithPasskey")
  const publicClient = l1PublicClient(config)
  const [current, sources, scanHead] = await Promise.all([
    getOxideTuple(config),
    getOtherManifestSources(config),
    publicClient.getBlockNumber({ cacheTime: 0 }),
  ])
  for (const tuple of sources) {
    // Only a source the refund also reads, so a found address can be refunded.
    if (!isRetiredRollupSource(tuple, current)) continue
    // A deployment without SIPAs, such as Sky savings, handed out no deposit address.
    if (!tuple.depositSIPAImplementation && !tuple.registrationSIPAImplementation) continue
    const chain = await sourceChain(active, current, tuple, auth)
    if (chain.kind !== "generation") continue
    const lookup = { session: chain.session, tuple, publicClient, scanHead, sipa }
    // A failed search still lets the history find a plain deposit address.
    let searchFailure: unknown
    const searched = (search: Promise<ReturnType<typeof retiredSipaDeposit>>) =>
      search.catch((e: unknown) => {
        searchFailure = e
        return null
      })
    const found =
      (await searched(registrationDeposit({ ...lookup, handle }))) ??
      (await searched(resolverDeposit({ ...lookup, fundedAt })))
    if (found) return found
    const db = await readSourceHistory({
      session: chain.session,
      tuple,
      publicClient,
      masterSecret,
      scanHead,
      handle,
      deployments: sources.filter((t) => t.rollupVersion === tuple.rollupVersion),
    })
    const record = retiredSipaDeposit(db, sipa)
    if (record) return record
    if (searchFailure) throw searchFailure
    // A short read cannot say the address is absent.
    if (db.partial) throw new Error(`The history of ${tuple.portal} read short`)
  }
  return null
}

interface SourceLookup {
  session: SourceGenerationSession
  tuple: OxideEnvTuple
  publicClient: PublicClient
  scanHead: bigint
  sipa: Address
}

/** Every resolver operator and key the source's registry published, in the boundary's plain data. */
const sourceResolvers = async (o: SourceLookup) =>
  (await sourceResolverKeys(o)).map(({ owner, resolverPublicKey: key }) => ({
    operator: owner,
    publicKey: { x: key.x.toString(), y: key.y.toString() },
  }))

/** `sipa` as one of the account's registration addresses on `tuple`, announced on L2 or not. */
async function registrationDeposit(
  o: SourceLookup & { handle: string | undefined },
): Promise<ReturnType<typeof retiredSipaDeposit>> {
  const { tuple, handle } = o
  if (!handle || !tuple.registrationSIPAImplementation || !tuple.accountMetadataRegistry)
    return null
  const items = await o.session.registrationDeposit({
    tuple,
    sipa: o.sipa,
    handle,
    resolvers: await sourceResolvers(o),
  })
  return retiredSipaDeposit(retiredDatabaseOf(tuple.rollupVersion, items), o.sipa)
}

/** `sipa` as an address a resolver handed out on `tuple`, announced on L2 or not. */
async function resolverDeposit(
  o: SourceLookup & { fundedAt: number | undefined },
): Promise<ReturnType<typeof retiredSipaDeposit>> {
  const { tuple } = o
  if (!tuple.depositSIPAImplementation || !tuple.accountMetadataRegistry) return null
  const dayOf = (ms: number) => epochDay(Math.floor(ms / 1000))
  const items = await o.session.resolverDeposit({
    tuple,
    sipa: o.sipa,
    days: resolverSearchDays(dayOf(o.fundedAt ?? Date.now()), dayOf(Date.parse(tuple.deployedAt))),
    resolvers: await sourceResolvers(o),
  })
  return retiredSipaDeposit(retiredDatabaseOf(tuple.rollupVersion, items), o.sipa)
}
