import { normalizeTag as normalizeWalletTag } from "@obsidion/front-core/tag"
import { namehash } from "viem/ens"

export type TagStatus = "checking" | "available" | "taken" | "invalid" | "unavailable"

export type TagAvailability = {
  check: (tag: string) => Promise<TagStatus>
}

export const normalizeTag = (value: string) => normalizeWalletTag(value)
export const validTag = (tag: string) => normalizeWalletTag(tag) === tag

const PROD_HOST = /^(www\.)?zk\.money$/
const ACCOUNT_TIMEOUT_MS = 2000

export const accountAvailability = (hostname: string): TagAvailability => {
  const prod = PROD_HOST.test(hostname)
  const account = prod ? "https://account.zk.money" : "https://account.staging.zk.money"
  const domain = prod ? "zk.money" : "zkmoneystaging.eth"
  return {
    async check(tag) {
      try {
        const nameHash = namehash(`${tag}.${domain}`)
        const response = await fetch(`${account}/domain/available?nameHash=${nameHash}`, {
          credentials: "omit",
          signal: AbortSignal.timeout(ACCOUNT_TIMEOUT_MS),
        })
        if (!response.ok) return "unavailable"
        const body = (await response.json()) as { status?: string; blocked?: boolean }
        if (body.status === "available" && body.blocked !== true) return "available"
        if (body.status === "reserved" || body.status === "blocked" || body.blocked === true)
          return "taken"
        return "unavailable"
      } catch {
        return "unavailable"
      }
    },
  }
}

export async function tagSuggestions(
  tag: string,
  availability: TagAvailability,
): Promise<string[]> {
  const base = tag.replace(/-+$/, "").slice(0, 20)
  const candidates = [`${base}-1`, `${base}-2`, `${base}pay`]
    .map((candidate) => candidate.slice(0, 31))
    .filter(
      (candidate, index, all) =>
        candidate !== tag && validTag(candidate) && all.indexOf(candidate) === index,
    )
  const results = await Promise.all(
    candidates.slice(0, 3).map(async (candidate) => {
      try {
        return (await availability.check(candidate)) === "available" ? candidate : null
      } catch {
        return null
      }
    }),
  )
  return results.filter((candidate): candidate is string => candidate !== null)
}