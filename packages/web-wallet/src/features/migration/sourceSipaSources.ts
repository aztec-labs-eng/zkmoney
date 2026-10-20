/**
 * A retired deployment's SIPAs and their swept deposits, found from chain data alone: the source
 * rollup's `SIPA` events and the L1 `Sweep` and `Deposit` logs. A new device finds them too.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createRefundDepositL1Reads,
  deploymentScanRange,
  deriveBootstrapKey,
  deriveRefundableSipaSources,
  deriveStealthKey,
  scanSweptDeposits,
  setupSipaDiscovery,
} from "@obsidion/front-core"
import {
  fetchHistoricalSipaResolverOperators,
  resolverSelectionPolicy,
  fetchSipaEvents,
  predictAccountAddress,
} from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { getWebBroadcasterArtifact } from "../../config/classArtifacts"
import { getConfig } from "../../config/env"
import type { SourceChain } from "./historicTokenContext"

export interface SourceSipaScan {
  /** Where the deployment's rollup is read. */
  chain: SourceChain
  tuple: OxideEnvTuple
  /** The live deployment, whose resolver record a same-rollup roll re-points. */
  current: OxideEnvTuple
  publicClient: PublicClient
  masterSecret: Parameters<typeof deriveStealthKey>[0]
  /** One L1 head bounds every scan of one pass. */
  scanHead: bigint
}

export async function sourceSipaSources(o: SourceSipaScan) {
  const { chain, tuple, publicClient } = o
  const stealthPublicKey = deriveStealthKey(o.masterSecret).publicKey
  // An account-protocol deployment commits its SIPAs to the owner's L1 account.
  const recoveryAccount =
    tuple.sipaRecoveryProtocol === "account" && tuple.accountFactory
      ? await predictAccountAddress(
          publicClient,
          tuple.accountFactory as Address,
          deriveBootstrapKey(o.masterSecret).address,
        )
      : undefined
  if (chain.kind === "generation") {
    const override = getConfig()
      .sourceRollups?.flatMap((rollup) => rollup.pins)
      .find((pin) => pin.portal.toLowerCase() === tuple.portal.toLowerCase())?.resolverL2Address
    if (!tuple.accountMetadataRegistry || !tuple.forwardingTable)
      throw new Error("The source deployment has no resolver registry or forwarding table")
    const senders = override
      ? [override]
      : (
          await fetchHistoricalSipaResolverOperators(
            publicClient,
            tuple.accountMetadataRegistry as Address,
            await deploymentScanRange(publicClient, tuple, o.scanHead),
            {
              forwardingTable: tuple.forwardingTable,
              resolverGatewayUrl: tuple.resolverGatewayUrl,
              ...resolverSelectionPolicy(getConfig().network),
            },
          )
        ).map((record) => record.l2Address)
    const sources = await chain.session.sipaSources({
      tuple,
      resolverL2Addresses: senders,
      stealthPublicKey: { x: stealthPublicKey.x.toString(), y: stealthPublicKey.y.toString() },
      recoveryAccount,
    })
    return sources.map((source) => ({ ...source, origin: "sipa-event" as const }))
  }
  const { recipient, events } = await pxeSipaEvents({ ...o, chain })
  return deriveRefundableSipaSources({
    events,
    recipientL2Address: recipient,
    stealthPublicKey,
    tuple,
    recoveryAccount,
  })
}

/** The `SIPA` events on a rollup this release's PXE reads. */
async function pxeSipaEvents(o: SourceSipaScan & { chain: Extract<SourceChain, { kind: "pxe" }> }) {
  const { chain, tuple, publicClient } = o
  // Registers the senders the deployment's `SIPA` events are tagged with: the resolver, and the
  // deployment's ClaimFPC for the broadcasts it sponsored.
  await setupSipaDiscovery({
    artifactFor: (address) => getWebBroadcasterArtifact(chain.wallet, address),
    pxe: chain.wallet.pxe as never,
    node: chain.wallet.node as never,
    publicClient,
    tuple,
    network: getConfig().network,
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
export async function sourceSweptDeposits(
  o: SourceSipaScan & { readSipaBalance?: (sipaAddress: string) => Promise<bigint> },
) {
  const sources = await sourceSipaSources(o)
  if (!sources.length) return { descriptors: [], inTransit: [] }
  return scanSweptDeposits({
    sources,
    l1Reads: createRefundDepositL1Reads(
      o.publicClient,
      o.tuple.portal as Address,
      await deploymentScanRange(o.publicClient, o.tuple, o.scanHead),
    ),
    readSipaBalance: o.readSipaBalance,
  })
}
