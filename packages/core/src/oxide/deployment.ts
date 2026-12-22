import type { OxideEnvTuple, OxideFeature, SipaGeneration } from "../types/index.js"
import { sipaGenerations } from "./sipaGenerations.js"

export type { OxideFeature }

export type SipaIntentName = "deposit" | "registration" | "add-passkey"

export const SIPA_INTENT_NAMES: readonly SipaIntentName[] = [
  "deposit",
  "registration",
  "add-passkey",
]

export interface OxideBridge {
  key?: string
  id?: string
  underlying: string
  token: string
  portal: string
  l2Token: string
  tuple: OxideEnvTuple
}

export interface OxideDeployment {
  label: string
  chainId?: string
  rollupVersion: string
  forwardingTable?: string
  sipaGeneration?: SipaGeneration
  feeToken?: string
  bridges: readonly OxideBridge[]
  features?: readonly OxideFeature[]
}

export interface OxideRowTerms {
  sweepTip: bigint
  beneficiaryFee: bigint
}

export interface OxideTableRow {
  bridge: OxideBridge
  intents: Partial<Record<SipaIntentName, OxideRowTerms>>
  txAmountCap: bigint
}

export interface OxideDeploymentTable {
  deployment: OxideDeployment
  rows: readonly OxideTableRow[]
  beneficiary?: string
}

const sameAddress = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

export function bridgeUnderlying(tuple: Pick<OxideEnvTuple, "token" | "underlying">): string {
  return tuple.underlying ?? tuple.token
}

export function bridgeOfTuple(tuple: OxideEnvTuple): OxideBridge {
  return {
    ...(tuple.bridgeKey ? { key: tuple.bridgeKey } : {}),
    ...(tuple.bridgeId ? { id: tuple.bridgeId } : {}),
    underlying: bridgeUnderlying(tuple),
    token: tuple.token,
    portal: tuple.portal,
    l2Token: tuple.l2Token,
    tuple,
  }
}

export function deploymentOfTuples(
  tuples: readonly [OxideEnvTuple, ...OxideEnvTuple[]],
): OxideDeployment {
  const [first] = tuples
  const [sipaGeneration] = sipaGenerations(first)
  return {
    label: first.version,
    ...(first.chainId ? { chainId: first.chainId } : {}),
    rollupVersion: first.rollupVersion,
    ...(first.forwardingTable ? { forwardingTable: first.forwardingTable } : {}),
    ...(sipaGeneration ? { sipaGeneration } : {}),
    ...(first.feeToken ? { feeToken: first.feeToken } : {}),
    bridges: tuples.map(bridgeOfTuple),
    ...(first.features?.length ? { features: first.features } : {}),
  }
}

export function bridgeByToken(deployment: OxideDeployment, token: string): OxideBridge | undefined {
  return deployment.bridges.find((bridge) => sameAddress(bridge.underlying, token))
}

export function bridgeByPortal(
  deployment: OxideDeployment,
  portal: string,
): OxideBridge | undefined {
  return deployment.bridges.find((bridge) => sameAddress(bridge.portal, portal))
}

export function featureBridge(
  deployment: OxideDeployment,
  feature: Pick<OxideFeature, "bridges">,
  role: string,
): OxideBridge | undefined {
  const id = feature.bridges[role]
  return id === undefined ? undefined : deployment.bridges.find((bridge) => bridge.id === id)
}

export function feeTokenBridge(deployment: OxideDeployment): OxideBridge | undefined {
  return deployment.feeToken ? bridgeByToken(deployment, deployment.feeToken) : undefined
}

export function sipaIntentToken(
  deployment: Pick<OxideDeployment, "feeToken">,
  intent: SipaIntentName,
  token: string,
): string {
  return intent === "deposit" ? token : deployment.feeToken ?? token
}

export function sipaIntentBridge(
  deployment: OxideDeployment,
  intent: SipaIntentName,
  token: string,
): OxideBridge | undefined {
  return bridgeByToken(deployment, sipaIntentToken(deployment, intent, token))
}

export function tableRowByToken(
  table: OxideDeploymentTable,
  token: string,
): OxideTableRow | undefined {
  return table.rows.find((row) => sameAddress(row.bridge.underlying, token))
}

export function tableRowByPortal(
  table: OxideDeploymentTable,
  portal: string,
): OxideTableRow | undefined {
  return table.rows.find((row) => sameAddress(row.bridge.portal, portal))
}

export function feeTokenRow(table: OxideDeploymentTable): OxideTableRow | undefined {
  const { feeToken } = table.deployment
  return feeToken ? tableRowByToken(table, feeToken) : undefined
}

export function sipaIntentRow(
  table: OxideDeploymentTable,
  intent: SipaIntentName,
  token: string,
): OxideTableRow | undefined {
  const row = tableRowByToken(table, sipaIntentToken(table.deployment, intent, token))
  return row?.intents[intent] ? row : undefined
}

export function rowSweepFee(row: OxideTableRow, intent: SipaIntentName): bigint | undefined {
  const terms = row.intents[intent]
  return terms && terms.sweepTip + terms.beneficiaryFee
}
