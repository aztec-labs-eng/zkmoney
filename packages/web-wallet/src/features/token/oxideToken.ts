/**
 * An oxide token's immutables, and what the wallet derives from them: its portal, TeeRegistry, portal domain, name,
 * symbol and decimals. The manifest only says which tokens exist: the bridge listing a token names the portal its
 * immutables are read from, and every token call checks the token's address commits to them. Their `maxNoteAmount` is
 * the portal's `TX_AMOUNT_CAP()`, which the limits check every amount against.
 *
 * An immutable read that fails is retried before any screen reports it; only after the last attempt does the promise
 * reject and the cache slot drop, so the next caller reads again.
 */
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  readOxideTokenImmutables,
  type OxideTokenImmutables,
  type PortalDomain,
  type RegisteredTeeSigner,
} from "@obsidion/sdk"
import { fleetSignerConnector, sharedFleetSigners } from "@obsidion/front-core"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex, PublicClient } from "viem"
import { getConfig } from "../../config/env"
import {
  fleetUrl,
  getManifestBridges,
  getOxideTuple,
  l1PublicClient,
  requireTupleField,
} from "../../config/oxideTuple"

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

/** The manifest bridge that lists `token`. */
export async function bridgeOfToken(token: string): Promise<OxideEnvTuple> {
  const key = token.toLowerCase()
  const bridge = (await getManifestBridges(getConfig())).find(
    (t) => t.l2Token.toLowerCase() === key,
  )
  if (!bridge) throw new Error(`No oxide bridge lists the token ${token}`)
  return bridge
}

const immutablesByToken = new Map<string, Promise<OxideTokenImmutables>>()

/** The immutables of the token at `token`, read off the portal of the bridge that lists it. */
export function oxideTokenImmutablesOf(
  token: AztecAddress | string,
): Promise<OxideTokenImmutables> {
  const key = token.toString().toLowerCase()
  let value = immutablesByToken.get(key)
  if (!value) {
    const pending = bridgeOfToken(key).then((bridge) =>
      tokenImmutables(l1PublicClient(getConfig()), bridge.portal as Address),
    )
    immutablesByToken.set(key, pending)
    pending.catch(() => {
      if (immutablesByToken.get(key) === pending) immutablesByToken.delete(key)
    })
    value = pending
  }
  return value
}

/** The portal `token`'s immutables commit to. */
export async function portalOfToken(token: AztecAddress | string): Promise<Address> {
  return (await oxideTokenImmutablesOf(token)).portal.toString() as Address
}

/** The domain `token`'s withdrawal messages hash under. */
export async function portalDomainOfToken(token: AztecAddress | string): Promise<PortalDomain> {
  return portalDomain(await portalOfToken(token))
}

let fleetSigners: { l1RpcUrl: string; connect: ReturnType<typeof sharedFleetSigners> } | undefined

/** How every flow connects its co-signer: one signer per fleet and portal domain. */
export function connectFleetSigner(fleet: string, portal: Hex): Promise<RegisteredTeeSigner> {
  const { l1RpcUrl, l1Chain } = getConfig()
  if (fleetSigners?.l1RpcUrl !== l1RpcUrl) {
    fleetSigners = {
      l1RpcUrl,
      connect: sharedFleetSigners(fleetSignerConnector(l1RpcUrl, l1Chain)),
    }
  }
  return fleetSigners.connect(fleet, portal)
}

/** The co-signer for `token`: its deployment's fleet, sealing to the domain of the portal its immutables name. */
export async function teeSignerOfToken(token: AztecAddress | string): Promise<RegisteredTeeSigner> {
  const [bridge, portal] = await Promise.all([
    bridgeOfToken(token.toString()),
    portalOfToken(token),
  ])
  return connectFleetSigner(fleetUrl(getConfig(), bridge), portal)
}
