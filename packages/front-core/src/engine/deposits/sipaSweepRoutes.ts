import type { Address, PublicClient } from "viem"
import { sipaGenerationOf, type SipaIntentName } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { isIntentDeployArgs, type SipaSweepDeployArgs, type SipaSweepRoute } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import { depositTokenRoutes } from "../../oxide/depositTokenRoutes"
import { readSipaFunding } from "../../oxide/sipaFunding"
import { sipaSweepRoutes } from "../../oxide/sipaSweepRoutes"
import { WalletError } from "../errors"
import type { PageChainConfig } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"

/**
 * The sweeps a SIPA needs for `intent`: every token the table it commits to accepts, each through its settling row's
 * subsidy. A per-type factory pins its table. A legacy SIPA commits to no table and sweeps `legacyToken` on `tuple`'s
 * bridge alone.
 */
export async function getSipaSweepRoutes(
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<ChainFacts, "sipaDeploymentTable">
  },
  tuple: OxideEnvTuple,
  sipaArgs: SipaSweepDeployArgs,
  intent: SipaIntentName,
  legacyToken: string,
  /** The SIPA's factory, when it is an earlier set's. */
  sipaFactory?: string,
): Promise<SipaSweepRoute[]> {
  if ("recoveryAddress" in sipaArgs) {
    return [
      {
        token: legacyToken as Address,
        portal: requireTupleField(tuple, "portal") as Address,
        depositSubsidy: requireTupleField(tuple, "depositSubsidy") as Address,
      },
    ]
  }
  const table = await page.chain
    .sipaDeploymentTable(sipaTableOf(tuple, sipaArgs, sipaFactory))
    .read()
  return sipaSweepRoutes(table, page.config.l1ChainId, intent, sipaFactory)
}

/** The forwarding table a SIPA of `sipaArgs` commits to: its own, else its set's. */
function sipaTableOf(
  tuple: OxideEnvTuple,
  sipaArgs: Exclude<SipaSweepDeployArgs, { recoveryAddress: unknown }>,
  sipaFactory?: string,
): string {
  const forwardingTable = isIntentDeployArgs(sipaArgs)
    ? sipaArgs.forwardingTable
    : sipaFactory
    ? sipaGenerationOf(tuple, { sipaFactory })?.forwardingTable
    : tuple.forwardingTable
  if (!forwardingTable) {
    throw new WalletError("config.invalid", "the SIPA's set publishes no forwarding table")
  }
  return forwardingTable
}

/**
 * Who a relayed sweep of a SIPA pays its tip to: the fee beneficiary of the table the SIPA commits to. The relay
 * vault pays the relayer, so the tip joins the beneficiary's fee. A legacy SIPA commits to no table and pays the
 * beneficiary of `tuple`'s. Never the zero address and never the operation executor, which no relayer drains.
 */
export async function sipaSweepTipRecipient(
  page: { chain: Pick<ChainFacts, "sipaDeploymentTable"> },
  tuple: OxideEnvTuple,
  sipaArgs: SipaSweepDeployArgs,
  sipaFactory?: string,
): Promise<Address> {
  const forwardingTable =
    "recoveryAddress" in sipaArgs
      ? tuple.forwardingTable
      : sipaTableOf(tuple, sipaArgs, sipaFactory)
  if (!forwardingTable) {
    throw new WalletError("config.invalid", "the SIPA's set publishes no forwarding table")
  }
  const { beneficiary } = await page.chain.sipaDeploymentTable(forwardingTable).read()
  if (
    !beneficiary ||
    /^0x0*$/i.test(beneficiary) ||
    beneficiary.toLowerCase() === tuple.operationExecutor?.toLowerCase()
  ) {
    throw new WalletError(
      "config.invalid",
      `forwarding table ${forwardingTable} names no fee beneficiary for a relayed sweep`,
    )
  }
  return beneficiary as Address
}

/**
 * The routes of `routes` whose sweep of `sipa` would settle now: the address holds the route's token above its row's
 * fee and, less the fee, within the row portal's cap. A relay runs every sweep it is sent at once, so a broadcast on
 * a relay deployment names these alone. A legacy SIPA commits to no table, so its one route is kept.
 */
export async function sweepableSipaRoutes(
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<ChainFacts, "sipaDeploymentTable" | "tokenMetadata">
  },
  publicClient: PublicClient,
  tuple: OxideEnvTuple,
  sipa: { address: Address; args: SipaSweepDeployArgs; factory?: string },
  intent: SipaIntentName,
  routes: readonly SipaSweepRoute[],
): Promise<SipaSweepRoute[]> {
  if ("recoveryAddress" in sipa.args) return [...routes]
  const table = await page.chain
    .sipaDeploymentTable(sipaTableOf(tuple, sipa.args, sipa.factory))
    .read()
  const accepted = depositTokenRoutes(table, page.config.l1ChainId, intent)
  const token = async (address: Address) => ({
    address,
    ...(await page.chain.tokenMetadata(address).read()),
  })
  const sweepable = await Promise.all(
    routes.map(async (route) => {
      const row = accepted.find((a) => a.token.toLowerCase() === route.token.toLowerCase())?.row
      const terms = row?.intents[intent]
      if (!row || !terms) return false
      const [sent, settlesIn] = await Promise.all([
        token(route.token),
        token(row.bridge.underlying as Address),
      ])
      const { status } = await readSipaFunding(publicClient, {
        sipa: sipa.address,
        routes: [
          {
            token: sent,
            settlesIn,
            fee: terms.sweepTip + terms.beneficiaryFee,
            txAmountCap: row.txAmountCap,
          },
        ],
      })
      return status.sweepable
    }),
  )
  return routes.filter((_, i) => sweepable[i])
}
