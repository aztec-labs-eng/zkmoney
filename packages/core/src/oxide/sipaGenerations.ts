// A deployment can replace its SIPA contracts in place. Each address a wallet handed out commits to the set it was
// derived under, so the wallet keeps every set: the entry's own, then the ones its `revisions` record. A set from
// before the per-intent factories (one `sipaFactory` for every intent) is not derivable and is not kept.

import type { OxideEnvTuple, SipaGeneration } from "../types/index.js"
import { L1_ADDRESS } from "./address.js"
import type { SipaIntentName } from "./deployment.js"

const FACTORY_FIELDS = {
  "deposit": "depositSIPAFactory",
  "registration": "registrationSIPAFactory",
  "add-passkey": "addPasskeySIPAFactory",
} as const satisfies Record<SipaIntentName, keyof SipaGeneration>

const FIELDS = [
  "depositSIPAFactory",
  "registrationSIPAFactory",
  "addPasskeySIPAFactory",
  "forwardingTable",
  "depositSIPAImplementation",
  "registrationSIPAImplementation",
  "addPasskeySIPAImplementation",
  "depositSubsidy",
] as const

type Field = (typeof FIELDS)[number]
type State = Partial<Record<Field, string>>

const same = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function generationOf(state: State): SipaGeneration | undefined {
  if (!state.depositSIPAFactory) return undefined
  const generation: SipaGeneration = { depositSIPAFactory: state.depositSIPAFactory }
  for (const field of FIELDS) if (state[field]) generation[field] = state[field]
  return generation
}

const generationKey = (generation: SipaGeneration): string =>
  FIELDS.map((field) => generation[field]?.toLowerCase() ?? "").join(":")

/** `value` as a field value: a string for an address, undefined for null, false when malformed. */
function fieldValue(value: unknown): string | undefined | false {
  if (value === null) return undefined
  return typeof value === "string" && L1_ADDRESS.test(value) ? value : false
}

/** The state before `revision`, or null when the revision is malformed. */
function undo(
  state: State,
  revision: unknown,
  newerMs: number,
  bridgeId: string | undefined,
): { state: State; ms: number } | null {
  if (!isRecord(revision) || typeof revision.updatedAt !== "string") return null
  const ms = Date.parse(revision.updatedAt)
  if (!/^\d{4}-\d{2}-\d{2}T/.test(revision.updatedAt) || !(ms < newerMs)) return null
  const before: State = { ...state }
  const apply = (source: Record<string, unknown>, field: Field): boolean => {
    if (!(field in source)) return true
    const value = fieldValue(source[field])
    if (value === false) return false
    if (value === undefined) delete before[field]
    else before[field] = value
    return true
  }
  if (!FIELDS.every((field) => apply(revision, field))) return null
  if (revision.bridges === undefined) return { state: before, ms }
  if (!Array.isArray(revision.bridges)) return null
  for (const bridge of revision.bridges) {
    if (!isRecord(bridge) || typeof bridge.bridgeId !== "string" || !bridgeId) return null
    if (bridge.bridgeId === bridgeId && !apply(bridge, "depositSubsidy")) return null
  }
  return { state: before, ms }
}

/**
 * The SIPA sets earlier publishes of `entry` served, newest first. A revision lists only the values the next publish
 * overwrote or removed, so each set is rebuilt by undoing the revisions from the entry back. A malformed revision, or
 * one that restores the single `sipaFactory`, ends that: the sets after it stand, and the older ones are not kept.
 */
export function parsePriorSipaGenerations(
  entry: Record<string, unknown>,
  updatedMs: number,
): readonly SipaGeneration[] {
  const revisions = entry.revisions
  if (revisions === undefined) return Object.freeze([])
  if (!Array.isArray(revisions)) {
    console.warn("[oxide] manifest revisions is not an array; earlier SIPA sets are unknown")
    return Object.freeze([])
  }
  const bridgeId = typeof entry.bridgeId === "string" ? entry.bridgeId : undefined
  let state: State = {}
  for (const field of FIELDS) {
    const value = fieldValue(entry[field])
    if (value) state[field] = value
  }
  const current = generationOf(state)
  const seen = new Set(current ? [generationKey(current)] : [])
  const prior: SipaGeneration[] = []
  let newerMs = updatedMs
  for (let i = revisions.length - 1; i >= 0; i--) {
    const revision: unknown = revisions[i]
    if (isRecord(revision) && "sipaFactory" in revision) break
    const undone = undo(state, revision, newerMs, bridgeId)
    if (!undone) {
      console.warn(`[oxide] manifest revisions[${i}] is malformed; older SIPA sets are unknown`)
      break
    }
    ;({ state, ms: newerMs } = undone)
    const generation = generationOf(state)
    if (!generation || seen.has(generationKey(generation))) continue
    seen.add(generationKey(generation))
    prior.push(Object.freeze(generation))
  }
  return Object.freeze(prior)
}

/** Every SIPA set of the tuple's deployment: the current one first, then earlier ones, newest first. */
export function sipaGenerations(tuple: OxideEnvTuple): SipaGeneration[] {
  const current = generationOf(tuple)
  return [...(current ? [current] : []), ...(tuple.priorSipaGenerations ?? [])]
}

/** The factory that deploys a SIPA of `intent` in `set`. */
export function sipaFactoryOf(
  set: Partial<Pick<SipaGeneration, (typeof FACTORY_FIELDS)[SipaIntentName]>>,
  intent: SipaIntentName,
): string | undefined {
  return set[FACTORY_FIELDS[intent]]
}

/** The intent whose SIPAs `factory` deploys in `set`. */
export function sipaIntentOfFactory(
  set: Partial<Pick<SipaGeneration, (typeof FACTORY_FIELDS)[SipaIntentName]>>,
  factory: string,
): SipaIntentName | undefined {
  return (Object.keys(FACTORY_FIELDS) as SipaIntentName[]).find((intent) =>
    same(set[FACTORY_FIELDS[intent]], factory),
  )
}

/** The set whose factory deployed a SIPA. Each factory clones one implementation, so it alone decides. */
export function sipaGenerationOf(
  tuple: OxideEnvTuple,
  sipaFactory: string,
): SipaGeneration | undefined {
  return sipaGenerations(tuple).find((generation) => !!sipaIntentOfFactory(generation, sipaFactory))
}
