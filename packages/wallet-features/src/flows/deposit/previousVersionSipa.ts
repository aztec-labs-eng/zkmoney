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
  retiredDatabaseOf,
  retiredSipaDeposit,
  searchResolverNonces,
  type OpenSourceChain,
  type Page,
  type RegistrationSeedStores,
  type ResolverSearchSpan,
  type SipaDepositFields,
  type Session,
} from "@obsidion/front-core/headless"
import { epochDay, type ObsidionAccount, type ObsidionWallet } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { readSourceHistory } from "../migration/sourceHistoryReplay"
import { sourceResolverKeys } from "../migration/sourceSipaSources"

/** What the lookup reads of the session: the account, its deposit records and its key. */
export type PreviousVersionSession = Pick<
  Session,
  "sipaDeposits" | "wallet" | "account" | "identity"
> & {
  page: Pick<Page, "config" | "chain" | "platform">
  auth: Pick<RegistrationSeedStores["auth"], "getSecretKey">
}

/**
 * Copies `sipa`'s record from the previous generation into this rollup's store, when it has one.
 * `sourceChain` opens the account's chain on a retired tuple. Each call searches the resolver
 * addresses at one band of daily nonces from `resolverFrom`, and the first, from 0, also searches
 * the registration addresses and the history. Returns where the next band starts when nothing was
 * found and nonces remain.
 */
export async function findPreviousVersionDeposit(
  session: PreviousVersionSession,
  sipa: Address,
  sourceChain: OpenSourceChain,
  resolverFrom = 0,
): Promise<number | undefined> {
  // The lookup's account: a switch during it never writes into another account's store.
  const { sipaDeposits, wallet, account, auth, identity } = session
  if (!account) throw new WalletError("recovery.signedOut")
  const { storage } = session.page.platform
  const kept = (
    await storage.account.readOtherDatabases((db) => retiredSipaDeposit(db, sipa))
  ).find(Boolean)
  const found = kept
    ? { record: kept }
    : await fromSourceGeneration(
        session.page,
        sipa,
        { wallet: await wallet.ready(), account: await account.ready() },
        sourceChain,
        auth,
        identity.get().value?.handle,
        resolverFrom,
      )
  if (found && "record" in found) await sipaDeposits.adopt(found.record)
  return found && "next" in found ? found.next : undefined
}

async function fromSourceGeneration(
  { config, chain: pageChain, platform }: Pick<Page, "config" | "chain" | "platform">,
  sipa: Address,
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
  sourceChain: OpenSourceChain,
  auth: PreviousVersionSession["auth"],
  handle: string | undefined,
  resolverFrom: number,
): Promise<{ record: SipaDepositFields } | { next: number } | null> {
  const masterSecret = await auth.getSecretKey()
  if (!masterSecret) throw new WalletError("account.unlockWithPasskey")
  const publicClient = pageChain.l1Client()
  const [current, sources, scanHead] = await Promise.all([
    pageChain.oxideTuple.read(),
    pageChain.otherManifestSources.read(),
    publicClient.getBlockNumber({ cacheTime: 0 }),
  ])
  const spans: ResolverSearchSpan<SipaDepositFields>[] = []
  // A search that fails on one deployment still lets the others find the address.
  let failure: unknown
  const keep = (e: unknown) => {
    failure ??= e
    return null
  }
  for (const tuple of sources) {
    // Only a source the refund also reads, so a found address can be refunded.
    if (!isRetiredRollupSource(tuple, current)) continue
    // A deployment without SIPAs, such as Sky savings, handed out no deposit address.
    if (!tuple.depositSIPAImplementation && !tuple.registrationSIPAImplementation) continue
    const chain = await sourceChain(active, current, tuple).catch(keep)
    if (chain?.kind !== "generation") continue
    const search = {
      page: { config, chain: pageChain },
      session: chain.session,
      tuple,
      publicClient,
      scanHead,
      sipa,
    }
    // A call for a later band follows a first one that searched these already.
    if (resolverFrom === 0) {
      const registration = await registrationDeposit({ ...search, handle }).catch(keep)
      if (registration) return { record: registration }
      const db = await readSourceHistory({
        ...search,
        page: { config, chain: pageChain, platform },
        masterSecret,
        handle,
        deployments: sources.filter((t) => t.rollupVersion === tuple.rollupVersion),
      }).catch(keep)
      const record = db && retiredSipaDeposit(db, sipa)
      if (record) return { record }
      // A short read may have missed the address, so the next call reads the history again.
      if (db?.partial) keep(new Error(`The v5 history of ${tuple.portal} read short`))
    }
    const span = await resolverSpan(search).catch(keep)
    if (span) spans.push(span)
  }
  const found = await searchResolverNonces(spans, resolverFrom)
  if (found && "record" in found) return found
  if (failure) throw failure
  return found
}

/** `sipa` as one of the account's registration addresses on `tuple`, announced on L2 or not. */
async function registrationDeposit(o: {
  page: Pick<Page, "config" | "chain">
  session: SourceGenerationSession
  tuple: OxideEnvTuple
  publicClient: PublicClient
  scanHead: bigint
  sipa: Address
  handle: string | undefined
}): Promise<ReturnType<typeof retiredSipaDeposit>> {
  const { tuple, handle } = o
  if (!handle || !tuple.registrationSIPAImplementation || !tuple.accountMetadataRegistry)
    return null
  const resolvers = await sourceResolverKeys(o)
  const items = await o.session.registrationDeposit({
    tuple,
    sipa: o.sipa,
    handle,
    resolvers: resolvers.map(({ owner, resolverPublicKey: key }) => ({
      operator: owner,
      publicKey: { x: key.x.toString(), y: key.y.toString() },
    })),
  })
  return retiredSipaDeposit(retiredDatabaseOf(tuple.rollupVersion, items), o.sipa)
}

/** `tuple`'s resolver addresses over every day of the deployment, or null where no resolver served. */
async function resolverSpan(o: {
  page: Pick<Page, "config" | "chain">
  session: SourceGenerationSession
  tuple: OxideEnvTuple
  publicClient: PublicClient
  scanHead: bigint
  sipa: Address
}): Promise<ResolverSearchSpan<SipaDepositFields> | null> {
  const { tuple, publicClient } = o
  if (
    !tuple.ensDomain ||
    tuple.sipaRecoveryProtocol !== "account" ||
    !tuple.depositSIPAImplementation
  )
    return null
  const { fromBlock, toBlock } = await deploymentScanRange(publicClient, tuple, o.scanHead)
  const [first, last, resolvers] = await Promise.all([
    publicClient.getBlock({ blockNumber: fromBlock }),
    publicClient.getBlock({ blockNumber: toBlock }),
    sourceResolverKeys(o),
  ])
  const keys = new Map(
    resolvers.map(({ resolverPublicKey: k }) => [
      `${k.x}:${k.y}`,
      { x: k.x.toString(), y: k.y.toString() },
    ]),
  )
  const fromDay = epochDay(first.timestamp)
  const toDay = epochDay(last.timestamp)
  return {
    slots: (toDay - fromDay + 1) * keys.size,
    async search(nonces) {
      const items = await o.session.resolverDeposit({
        tuple,
        sipa: o.sipa,
        resolvers: [...keys.values()],
        fromDay,
        toDay,
        nonces,
      })
      return retiredSipaDeposit(retiredDatabaseOf(tuple.rollupVersion, items), o.sipa)
    },
  }
}
