/**
 * Live availability of a tag as it is typed, from account-service's open `GET /domain/available`:
 * the global blocklist plus reservations held by other in-flight claims. Neither is visible to the
 * Registry read behind `getClaimStatus`, which only sees names already on chain.
 *
 * Advisory. Every failure resolves to "unknown" and leaves the pick open, because `/domain/sign`
 * decides the claim and re-checks both gates itself.
 */
import { useEffect, useState } from "react"
import { composeWireNameHash, isValidTag, normalizeTag } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"

export type NameAvailability = "available" | "reserved" | "blocked" | "unknown"

const DEBOUNCE_MS = 350
const TIMEOUT_MS = 5000

function isStatus(value: unknown): value is Exclude<NameAvailability, "unknown"> {
  return value === "available" || value === "reserved" || value === "blocked"
}

/**
 * One probe of a bare tag. Never throws: a non-200, an unrecognised body, the timeout and an
 * offline browser all read as "unknown". The tag is folded here rather than trusted from the
 * caller: `composeWireNameHash` hashes what it is given, so an unfolded tag probes a node no
 * resolver would ever look up.
 *
 * The request is spelled out here because front-core's `AccountServiceClient` carries no
 * availability method. Move it onto that client once it has one.
 */
export async function probeNameAvailability(handle: string): Promise<NameAvailability> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const config = getConfig()
    const tuple = await getOxideTuple(config)
    const nameHash = composeWireNameHash(normalizeTag(handle), requireTupleField(tuple, "ensDomain"))
    const res = await fetch(
      `${config.accountServiceUrl.replace(/\/$/, "")}/domain/available?nameHash=${nameHash}`,
      { headers: { accept: "application/json" }, signal: controller.signal },
    )
    if (!res.ok) return "unknown"
    const body = (await res.json().catch(() => ({}))) as { status?: unknown }
    return isStatus(body.status) ? body.status : "unknown"
  } catch {
    return "unknown"
  } finally {
    clearTimeout(timer)
  }
}

/** A tag's answer, plus whether one is still being worked out. */
export type NameCheck = { status: NameAvailability; checking: boolean }

/**
 * Debounced probe of the tag being typed. `checking` covers the debounce and the request together,
 * so the caller shows one uninterrupted spinner rather than blinking between the two; `status`
 * stays "unknown" until an answer lands. The cleanup drops both the pending debounce and a reply
 * that arrives after the tag moved on.
 */
export function useNameAvailability(handle: string, enabled: boolean): NameCheck {
  const [check, setCheck] = useState<NameCheck>({ status: "unknown", checking: false })
  useEffect(() => {
    if (!enabled || !isValidTag(handle)) {
      setCheck({ status: "unknown", checking: false })
      return
    }
    setCheck({ status: "unknown", checking: true })
    let live = true
    const timer = setTimeout(() => {
      void probeNameAvailability(handle).then((status) => {
        if (live) setCheck({ status, checking: false })
      })
    }, DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [handle, enabled])
  return check
}
