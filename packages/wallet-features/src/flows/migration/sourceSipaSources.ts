import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple, SourceSipaScan as SourceSipaScanParams } from "@obsidion/core/types"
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
  type SourceChain,
} from "@obsidion/front-core/headless"
import {
  fetchHistoricalResolverKeys,
  fetchHistoricalSipaResolverOperators,
  fetchSipaEvents,
  predictAccountAddress,
} from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"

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
  page: Pick<Page, "chain">
  chain: SourceChain
  tuple: OxideEnvTuple
  publicClient: PublicClient
  masterSecret: Parameters<typeof deriveStealthKey>[0]
  scanHead: bigint
  derivation?: SipaDerivation
}

export type SourceSipaSearch = SourceSipaScan & { handle: string | undefined }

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
        resolverOperator: tuple.resolverOperator,
        resolverGatewayUrl: tuple.resolverGatewayUrl,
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

async function registrationSources(
  o: Omit<SourceSipaSearch, "chain">,
  recipient: string,
): Promise<RefundableSipaSource[]> {
  const { tuple, handle } = o
  if (!handle || !tuple.ensDomain || !tuple.registrationSIPAImplementation) return []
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

async function pxeSipaEvents(o: SourceSipaScan & { chain: Extract<SourceChain, { kind: "pxe" }> }) {
  const { chain, tuple, publicClient } = o
  const { setupSipaDiscovery } = o.derivation ?? FRONT_CORE_DERIVATION
  await setupSipaDiscovery({
    artifactFor: (address) => o.page.chain.broadcasterArtifact(chain.wallet, address),
    pxe: chain.wallet.pxe as never,
    node: chain.wallet.node as never,
    scans: o.page.chain.scans,
    publicClient,
    tuple,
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

export async function sourceSweptDeposits(o: SourceSipaSearch) {
  return sweptDepositsOf(o, await sourceSipaSources(o))
}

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
