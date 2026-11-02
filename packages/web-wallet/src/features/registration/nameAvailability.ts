/** Live name policy and grant status while a tag is typed. `/domain/sign` remains authoritative. */
import {
  AccountServiceClient,
  composeWireNameHash,
  memoryStore,
  normalizeTag,
  useStore,
  within,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import type { DrawnNameResponse } from "@obsidion/core/types"
import { getConfig } from "../../config/env"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { useScreenFlow } from "../../ui/useScreenFlow"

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
type Checked = NameCheck & { handle: string | null; grantToken?: string }

const UNKNOWN: NameProbe = { status: "unknown", grantValid: false, grantBound: false }
const IDLE: Checked = { ...UNKNOWN, handle: null, checking: false }

const grantFor = (grant: RouteNameGrant | undefined, handle: string) =>
  grant && grant.handle === normalizeTag(handle) ? grant.token : undefined

/**
 * The name check's flow: `typed` probes a tag `DEBOUNCE_MS` after it settles, under the route
 * grant that names it. A newer tag, or the screen leaving, drops the pending debounce and a reply
 * that arrives after.
 */
export function openNameCheck(
  live: () => { handle: string; grant?: RouteNameGrant },
  probe = probeNameAvailability,
) {
  const state = memoryStore<Checked>(IDLE)
  let pending = new AbortController()
  const typed = (handle: string) => {
    pending.abort()
    pending = new AbortController()
    if (normalizeTag(handle) === null) return state.set(IDLE)
    const grantToken = grantFor(live().grant, handle)
    state.set({ ...UNKNOWN, handle, grantToken, checking: true })
    const { signal } = pending
    const timer = setTimeout(() => {
      void probe(handle, grantToken).then((answer) => {
        if (!signal.aborted) state.set({ ...answer, handle, grantToken, checking: false })
      })
    }, DEBOUNCE_MS)
    signal.addEventListener("abort", () => clearTimeout(timer))
  }
  return {
    state: state.readonly,
    typed,
    start(signal: AbortSignal) {
      typed(live().handle)
      signal.addEventListener("abort", () => pending.abort())
    },
  }
}

/**
 * The typed tag's availability, from a name-check flow per mount; the field's `onChange` passes
 * each edit to `typed`. `checking` covers the debounce and the request together, so the caller
 * shows one uninterrupted spinner, and `status` stays "unknown" until an answer lands. A
 * disabled check reads as nothing checked.
 */
export function useNameAvailability(handle: string, enabled: boolean, grant?: RouteNameGrant) {
  const flow = useScreenFlow({ handle, grant }, openNameCheck)
  const checked = useStore(flow.state)
  const current = checked.handle === handle && checked.grantToken === grantFor(grant, handle)
  const check: NameCheck =
    !enabled || normalizeTag(handle) === null
      ? { ...UNKNOWN, checking: false }
      : current
      ? {
          status: checked.status,
          checking: checked.checking,
          grantValid: checked.grantValid,
          grantBound: checked.grantBound,
        }
      : { ...UNKNOWN, checking: true }
  return { ...check, typed: flow.typed }
}
