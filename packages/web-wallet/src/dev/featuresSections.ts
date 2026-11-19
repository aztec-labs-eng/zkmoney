import { FEATURES } from "@obsidion/config-client"
import { WalletError } from "@obsidion/core/errors"

/** One part of the features document the editor edits on its own, as JSON text. */
export interface FeaturesSection {
  /** `chains`, or `features.<id>`. */
  key: string
  /** The feature id; the chains section has none. */
  label?: string
  /** Empty means not set. */
  text: string
}

export interface SplitFeaturesDocument {
  /** Every top-level key but `chains` and `features`; read-only in the editor. */
  envelope: Record<string, unknown>
  sections: FeaturesSection[]
}

const CHAINS = "chains"
const FEATURE = "features."
const pretty = (value: unknown) => JSON.stringify(value, null, 2)
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

/** Chains first, then each registry feature in order, then ids the registry does not know. */
export function splitFeaturesDocument(
  document: unknown,
  registryIds: readonly string[] = FEATURES.map((definition) => definition.id),
): SplitFeaturesDocument {
  const { chains = [], features, ...envelope } = isRecord(document) ? document : {}
  const entries = isRecord(features) ? features : {}
  const ids = [...registryIds, ...Object.keys(entries).filter((id) => !registryIds.includes(id))]
  return {
    envelope,
    sections: [
      { key: CHAINS, text: pretty(chains) },
      ...ids.map((id) => ({
        key: FEATURE + id,
        label: id,
        text: id in entries ? pretty(entries[id]) : "",
      })),
    ],
  }
}

/** The whole document; throws `config.invalid` naming the first section that is not JSON. */
export function assembleFeaturesDocument({
  envelope,
  sections,
}: SplitFeaturesDocument): Record<string, unknown> {
  const document: Record<string, unknown> = { ...envelope }
  const features: Record<string, unknown> = {}
  for (const { key, text } of sections) {
    if (!text.trim()) continue
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (error) {
      throw new WalletError("config.invalid", `${key}: ${(error as Error).message}`, {
        cause: error,
        data: { section: key, reason: (error as Error).message },
      })
    }
    if (key === CHAINS) document.chains = value
    else features[key.slice(FEATURE.length)] = value
  }
  document.features = features
  return document
}

/**
 * Sorts issue lines (`<path>: <message>`) by the section their path points at. A line whose path
 * names no listed section goes to `document`.
 */
export function routeIssues(
  issues: readonly string[],
  keys: readonly string[],
): { document: string[]; sections: Record<string, string[]> } {
  const routed = { document: [] as string[], sections: {} as Record<string, string[]> }
  for (const issue of issues) {
    const key = sectionOf(issue)
    if (key && keys.includes(key)) (routed.sections[key] ??= []).push(issue)
    else routed.document.push(issue)
  }
  return routed
}

function sectionOf(issue: string): string | undefined {
  const path = issue.slice(0, Math.max(issue.indexOf(": "), 0))
  if (!/^[\w.]+$/.test(path)) return undefined
  const [head, id] = path.split(".")
  if (head === CHAINS) return CHAINS
  return head === "features" && id ? FEATURE + id : undefined
}
