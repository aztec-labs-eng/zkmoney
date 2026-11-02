/** Live name policy and grant status while a tag is typed. `/domain/sign` remains authoritative. */
import { useEffect, useState } from "react"
import {
  AccountServiceClient,
  composeWireNameHash,
  memoryStore,
  normalizeTag,
  useStore,
  within,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import type { DrawnNameResponse } from "@obsidion/core/types"
import { getConfig } from "../../config/env"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { debouncedLookup } from "../../lib/debouncedLookup"

export type NameAvailability = "available" | "reserved" | "blocked" | "blocked-reserved" | "unknown"
export type RouteNameGrant = { handle: string; token: string }

/** The probe cannot identify a reservation holder. */
export function nameIsUnavailable(
  status: NameAvailability,
  { resuming, allowBlocked = false }: { resuming: boolean; allowBlocked?: boolean },
): boolean {
  const blocked = status === "blocked" || status === "blocked-reserved"
  const reserved = status === "reserved" || status === "blocked-reserved"
  return (blocked && !allowBlocked) || (reserved && !resuming)
}

const DEBOUNCE_MS = 350
// A type-ahead spinner must not outlast the user's patience on a dead network.
const TIMEOUT_MS = 2000

function isStatus(value: unknown): value is "available" | "reserved" | "blocked" {
  return value === "available" || value === "reserved" || value === "blocked"
}

/** Credential-free: the probe is an open route, and typing a name must not need keys. */
const accountServiceReader = (config: ReturnType<typeof getConfig>) =>
  new AccountServiceClient(config.accountServiceUrl, { readOnly: true, timeoutMs: TIMEOUT_MS })

export type NameProbe = { status: NameAvailability; grantValid: boolean; grantBound: boolean }

async function readAvailability(handle: string, grantToken?: string) {
  const bare = normalizeTag(handle)
  if (bare === null) throw new WalletError("name.invalid", handle)
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  const nameHash = composeWireNameHash(bare, requireTupleField(tuple, "ensDomain"))
  return accountServiceReader(config).availableNameDetails(nameHash, grantToken)
}

/** A tag the claim server draws for a visitor with no passkey yet, with the grant its claim spends. */
export function drawTag(): Promise<DrawnNameResponse> {
  const config = getConfig()
  return getOxideTuple(config).then((tuple) =>
    new AccountServiceClient(config.accountServiceUrl, { readOnly: true }).drawName(
      requireTupleField(tuple, "ensDomain"),
    ),
  )
}

/** A route grant is usable until revoked, including after it is bound to a passkey. */
export async function routeGrantIsCurrent(handle: string, token: string): Promise<boolean> {
  const details = await readAvailability(handle, token)
  if (!isStatus(details.status)) throw new WalletError("name.statusUnread", String(details.status))
  return details.grantValid === true || details.grantBound === true
}

/** Fold the tag before probing; failures read as unknown with no validated grant. */
export async function probeNameAvailability(
  handle: string,
  grantToken?: string,
): Promise<NameProbe> {
  try {
    // The client's read retries would stretch the per-request timeout to several seconds.
    const { status, blocked, grantValid, grantBound } = await within(
      readAvailability(handle, grantToken),
      "nameAvailability",
      { ms: TIMEOUT_MS },
    )
    if (!isStatus(status)) return UNKNOWN
    const availability =
      status === "reserved" && blocked ? "blocked-reserved" : blocked ? "blocked" : status
    return {
      status: availability,
      grantValid: grantValid === true,
      grantBound: grantBound === true,
    }
  } catch {
    return UNKNOWN
  }
}

/** A tag's answer, plus whether one is still being worked out. */
export type NameCheck = NameProbe & { checking: boolean }

/** What a tag field holds: the typed tag, whether to check it, a tag it already holds, its grant. */
export interface NameInput {
  handle: string
  enabled: boolean
  held?: string
  grant?: RouteNameGrant
}

const UNKNOWN: NameProbe = { status: "unknown", grantValid: false, grantBound: false }

const checked = ({ handle, enabled, held }: NameInput) => {
  const tag = normalizeTag(handle)
  return enabled && tag !== null && tag !== held
}

/** The field's probe, `DEBOUNCE_MS` after its input settles, under the route grant that names it. */
export function nameLookup(input: ReadonlyStore<NameInput>, probe = probeNameAvailability) {
  return debouncedLookup("nameAvailability", input, DEBOUNCE_MS, async (now) => {
    if (!checked(now)) return undefined
    const grantToken = now.grant?.handle === normalizeTag(now.handle) ? now.grant.token : undefined
    return probe(now.handle, grantToken)
  })
}

/**
 * The tag a field types and its availability. `checking` covers the debounce and the request
 * together, so the caller shows one uninterrupted spinner, and `status` stays "unknown" until an
 * answer lands. A tag not checked reads as nothing checked.
 */
export function useNameAvailability(
  initial: string,
  { enabled = true, held, grant }: Omit<NameInput, "handle" | "enabled"> & { enabled?: boolean },
) {
  const [input] = useState(() => memoryStore<NameInput>({ handle: initial, enabled, held, grant }))
  const [lookup] = useState(() => nameLookup(input.readonly))
  const now = useStore(input.readonly)
  const answer = useStore(lookup)
  useEffect(() => {
    const was = input.get()
    const regranted = was.grant?.handle !== grant?.handle || was.grant?.token !== grant?.token
    if (was.enabled !== enabled || was.held !== held || regranted)
      input.set({ ...was, enabled, held, grant })
  }, [input, enabled, held, grant])
  const check: NameCheck = !checked({ ...now, enabled, held })
    ? { ...UNKNOWN, checking: false }
    : answer.status === "ready"
    ? { ...answer.value, checking: false }
    : { ...UNKNOWN, checking: true }
  return {
    typed: now.handle,
    setTyped: (handle: string) => input.set({ ...input.get(), handle }),
    ...check,
  }
}
