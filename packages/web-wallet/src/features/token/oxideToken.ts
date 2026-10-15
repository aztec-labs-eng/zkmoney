/**
 * The oxide token's immutables, read off its L1 portal and cached per portal. A counterfactual token needs its
 * immutables in every PXE that calls it, and the deployment manifest does not carry them. Their `maxNoteAmount` is the
 * portal's `TX_AMOUNT_CAP()`, which the limits check every amount against.
 *
 * An immutable read that fails is retried before any screen reports it; only after the last attempt does the promise
 * reject and the cache slot drop, so the next caller reads again.
 */
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  readOxideTokenImmutables,
  type OxideTokenImmutables,
  type PortalDomain,
} from "@obsidion/sdk"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, PublicClient } from "viem"
import { getConfig } from "../../config/env"
import {
  getAssetTuple,
  getOxideTuple,
  l1PublicClient,
  requireTupleField,
} from "../../config/oxideTuple"
import { findHistoricTuple } from "../migration/historicTokenContext"

/** Waits between the three attempts. */
const RETRY_DELAYS_MS = [500, 1_000]

const immutablesByPortal = new Map<string, Promise<OxideTokenImmutables>>()

export const portalContract = (client: PublicClient, portal: Address) =>
  new OxidePortalContract(
    client as unknown as ConstructorParameters<typeof OxidePortalContract>[0],
    portal,
  )

async function readWithRetry(client: PublicClient, portal: Address): Promise<OxideTokenImmutables> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readOxideTokenImmutables(portalContract(client, portal))
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) throw err
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]))
    }
  }
}

/** The immutables of the token `portal` binds. */
export function tokenImmutables(
  client: PublicClient,
  portal: Address,
): Promise<OxideTokenImmutables> {
  const key = portal.toLowerCase()
  let value = immutablesByPortal.get(key)
  if (!value) {
    const pending = readWithRetry(client, portal)
    immutablesByPortal.set(key, pending)
    pending.catch(() => {
      if (immutablesByPortal.get(key) === pending) immutablesByPortal.delete(key)
    })
    value = pending
  }
  return value
}

/** The portal's `TX_AMOUNT_CAP()`: the most one operation may move, in settlement-token units. */
export async function txAmountCap(client: PublicClient, portal: Address): Promise<bigint> {
  return (await tokenImmutables(client, portal)).maxNoteAmount
}

/** The cap of the active deployment, for callers holding neither a client nor the tuple. */
export async function currentTxAmountCap(): Promise<bigint> {
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  return txAmountCap(l1PublicClient(config), requireTupleField(tuple, "portal") as Address)
}

const domainByPortal = new Map<string, Promise<PortalDomain>>()

/** The domain withdrawal messages of `portal` hash under, read off L1 once per portal. */
export function portalDomain(portal: Address): Promise<PortalDomain> {
  const key = portal.toLowerCase()
  let value = domainByPortal.get(key)
  if (!value) {
    const pending = portalContract(l1PublicClient(getConfig()), portal).getPortalDomain()
    domainByPortal.set(key, pending)
    pending.catch(() => {
      if (domainByPortal.get(key) === pending) domainByPortal.delete(key)
    })
    value = pending
  }
  return value
}

/** The deployment whose token is `token`: the active one, a profile asset's, or a retired one. */
async function deploymentOfToken(token: string): Promise<OxideEnvTuple> {
  const config = getConfig()
  const names = (tuple?: OxideEnvTuple | null): tuple is OxideEnvTuple =>
    tuple?.l2Token.toLowerCase() === token.toLowerCase()
  const active = await getOxideTuple(config)
  if (names(active)) return active
  for (const asset of config.assets) {
    const tuple = await getAssetTuple(config, asset.symbol)?.catch(() => undefined)
    if (names(tuple)) return tuple
  }
  const historic = await findHistoricTuple(token)
  if (historic) return historic
  throw new Error(`No oxide deployment has the token ${token}`)
}

/** The immutables of the token at `token`, read off its deployment's portal. */
export async function oxideTokenImmutablesOf(token: AztecAddress): Promise<OxideTokenImmutables> {
  const deployment = await deploymentOfToken(token.toString())
  return tokenImmutables(l1PublicClient(getConfig()), deployment.portal as Address)
}
