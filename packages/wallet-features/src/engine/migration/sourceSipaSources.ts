/**
 * A retired deployment's SIPAs and their swept deposits, found from chain data alone: the source
 * rollup's `SIPA` events, the account's registration commitments and the L1 `Sweep` and `Deposit`
 * logs. A new device finds them too.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type {
  OxideEnvTuple,
  SourceGenerationSession,
  SourceSipaScan as SourceSipaScanParams,
} from "@obsidion/core/types"
import {
  deploymentScanRange,
  composeWireNameHash,
  deriveBootstrapKey,
  deriveRefundableSipaSources,
  deriveStealthKey,
  directDepositKey,
  registrationCommitments,
  scanSweptDeposits,
  setupSipaDiscovery,
  WalletError,
  type Page,
  type RefundableSipaSource,
} from "@obsidion/front-core/headless"
import {
  fetchHistoricalResolverKeys,
  fetchHistoricalSipaResolverOperators,
  resolverSelectionPolicy,
  fetchSipaEvents,
  predictAccountAddress,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"

/**
 * Where a retired deployment is read: through a PXE of this release, or, on a rollup of another
 * Aztec generation, through that generation's session.
 */
export type SourceChain =
  | { kind: "pxe"; wallet: ObsidionWallet; account: ObsidionAccount }
  | { kind: "generation"; session: SourceGenerationSession }

/**
 * Opens the account's chain on `historic`, a retired tuple, from `active`, the account on this
 * rollup. The front opens it: another generation's session runs from that generation's own bundle.
 */
export type OpenSourceChain = (
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
  current: OxideEnvTuple,
  historic: OxideEnvTuple,
) => Promise<SourceChain>

/** The derivations a scan finds the account's SIPAs with. */
export interface SipaDerivation {
  deriveStealthKey: typeof deriveStealthKey
  deriveRefundableSipaSources: typeof deriveRefundableSipaSources
  setupSipaDiscovery: typeof setupSipaDiscovery
}

const FRONT_CORE_DERIVATION: SipaDerivation = {
  deriveStealthKey,
  deriveRefundableSipaSources,
  setupSipaDiscovery,
}

export interface SourceSipaScan {
  page: Pick<Page, "config" | "chain">
  /** Where the deployment's rollup is read. */
  chain: SourceChain
  tuple: OxideEnvTuple
  publicClient: PublicClient
  masterSecret: Parameters<typeof deriveStealthKey>[0]
  /** One L1 head bounds every scan of one pass. */
  scanHead: bigint
  /** Front-core's own unless the caller passes them. */
  derivation?: SipaDerivation
}

/** A scan that also finds the registration addresses of the account's name, `handle`. */
export type SourceSipaSearch = SourceSipaScan & { handle: string | undefined }

/** The owner's L1 account, which an account-protocol deployment's SIPAs commit to. */
async function sipaRecoveryAccount(o: Omit<SourceSipaScan, "chain">) {
  const { tuple, publicClient } = o
  return tuple.sipaRecoveryProtocol === "account" && tuple.accountFactory
    ? await predictAccountAddress(
        publicClient,
        tuple.accountFactory as Address,
        deriveBootstrapKey(o.masterSecret).address,
      )
    : undefined
}

/** What another generation's session needs to find the deployment's SIPAs, in plain data. */
export async function sourceSipaScanParams(
  o: Omit<SourceSipaScan, "chain">,
): Promise<SourceSipaScanParams> {
  const { tuple, publicClient } = o
  if (!tuple.accountMetadataRegistry) throw new WalletError("migration.noResolverRegistry")
  const { deriveStealthKey } = o.derivation ?? FRONT_CORE_DERIVATION
  const stealthPublicKey = deriveStealthKey(o.masterSecret).publicKey
  const senders = (
    await fetchHistoricalSipaResolverOperators(
      publicClient,
      tuple.accountMetadataRegistry as Address,
      await deploymentScanRange(publicClient, tuple, o.scanHead),
      {
        forwardingTable: tuple.forwardingTable ?? tuple.portal,
        resolverGatewayUrl: tuple.resolverGatewayUrl,
        ...resolverSelectionPolicy(o.page.config.network),
      },
    )
  ).map((record) => record.l2Address)
  return {
    tuple,
    resolverL2Addresses: senders,
    stealthPublicKey: { x: stealthPublicKey.x.toString(), y: stealthPublicKey.y.toString() },
    recoveryAccount: await sipaRecoveryAccount(o),
  }
}

/** Every resolver operator and key the registry published on `tuple`'s deployment. */
export async function sourceResolverKeys(
  o: Pick<SourceSipaScan, "page" | "publicClient" | "tuple" | "scanHead">,
) {
  const { tuple, publicClient } = o
  if (!tuple.accountMetadataRegistry) throw new WalletError("migration.noResolverRegistry")
  return fetchHistoricalResolverKeys(
    publicClient,
    tuple.accountMetadataRegistry as Address,
    await deploymentScanRange(publicClient, tuple, o.scanHead),
  )
}

/**
 * The account's registration addresses, by the commitment their sweeps deposit to. An address the
 * wallet never announced has no `SIPA` event, but its funds wait in the portal all the same.
 */
async function registrationSources(
  o: Omit<SourceSipaSearch, "chain">,
  recipient: string,
): Promise<RefundableSipaSource[]> {
  const { tuple, handle } = o
  if (!handle || !tuple.ensDomain || !tuple.registrationSIPAImplementation) return []
  // One key under two operators commits to the same addresses.
  const keys = new Map(
    (await sourceResolverKeys(o)).map(({ resolverPublicKey: k }) => [`${k.x}:${k.y}`, k] as const),
  )
  const found = await registrationCommitments(
    o.masterSecret,
    composeWireNameHash(handle, tuple.ensDomain),
    recipient as Hex,
    [...keys.values()],
  )
  return found.map(({ salt, commitment }) => ({
    sipaAddress: directDepositKey(commitment),
    recipientL2Address: recipient,
    messageSecret: salt,
    recipientCommitment: commitment,
    direct: true,
  }))
}

export async function sourceSipaSources(o: SourceSipaSearch) {
  const { chain, tuple } = o
  // A deployment without SIPAs, such as Sky savings, has no resolver record to look up.
  if (!tuple.depositSIPAImplementation && !tuple.registrationSIPAImplementation) return []
  let recipient: string
  let announced: RefundableSipaSource[]
  if (chain.kind === "generation") {
    recipient = chain.session.address
    announced = (await chain.session.sipaSources(await sourceSipaScanParams(o))).map((source) => ({
      ...source,
      origin: "sipa-event" as const,
    }))
  } else {
    const synced = await pxeSipaEvents({ ...o, chain })
    const { deriveStealthKey, deriveRefundableSipaSources } = o.derivation ?? FRONT_CORE_DERIVATION
    recipient = synced.recipient
    announced = await deriveRefundableSipaSources({
      events: synced.events,
      recipientL2Address: recipient,
      stealthPublicKey: deriveStealthKey(o.masterSecret).publicKey,
      tuple,
      recoveryAccount: await sipaRecoveryAccount(o),
    })
  }
  return [...announced, ...(await registrationSources(o, recipient))]
}

/** The `SIPA` events on a rollup this release's PXE reads. */
async function pxeSipaEvents(o: SourceSipaScan & { chain: Extract<SourceChain, { kind: "pxe" }> }) {
  const { chain, tuple, publicClient } = o
  const { setupSipaDiscovery } = o.derivation ?? FRONT_CORE_DERIVATION
  // Registers the senders the deployment's `SIPA` events are tagged with: the resolver, and the
  // deployment's ClaimFPC for the broadcasts it sponsored.
  await setupSipaDiscovery({
    artifactFor: (address) => o.page.chain.broadcasterArtifact(chain.wallet, address),
    pxe: chain.wallet.pxe as never,
    node: chain.wallet.node as never,
    scans: o.page.chain.scans,
    publicClient,
    tuple,
    network: o.page.config.network,
    historical: true,
    sponsorFpc: tuple.fpcBeneficiary
      ? AztecAddress.fromStringUnsafe(tuple.fpcBeneficiary)
      : undefined,
    scanHead: o.scanHead,
  })
  const recipient = chain.account.getAddress()
  const events = await fetchSipaEvents(
    chain.wallet,
    AztecAddress.fromStringUnsafe(tuple.l2Token),
    recipient as never,
  )
  return {
    recipient: recipient.toString(),
    events: events.map((event) => ({
      messageSecret: event.sharedSecretSalt.toString(),
      resweepable: event.resweepable,
      intentHash: event.intentHash,
    })),
  }
}

/** Every swept deposit of the deployment's SIPAs, plus those still holding L1 funds. Any gap throws. */
export async function sourceSweptDeposits(o: SourceSipaSearch) {
  return sweptDepositsOf(o, await sourceSipaSources(o))
}

/** `sources`' swept deposits into the deployment's portal. */
export async function sweptDepositsOf(
  o: Pick<SourceSipaScan, "page" | "publicClient" | "tuple" | "scanHead">,
  sources: readonly RefundableSipaSource[],
) {
  const range = await deploymentScanRange(o.publicClient, o.tuple, o.scanHead)
  return scanSweptDeposits(
    {
      publicClient: o.publicClient,
      portal: o.tuple.portal as Address,
      token: o.tuple.token as Address,
      fromBlock: range.fromBlock,
      head: range.toBlock,
    },
    sources,
  )
}
