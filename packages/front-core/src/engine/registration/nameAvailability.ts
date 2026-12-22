import { WalletError } from "@obsidion/core/errors"
import type { DrawnNameResponse } from "@obsidion/core/types"
import { composeWireNameHash } from "../../core/services/wireDomain"
import { AccountServiceClient } from "../../oxide/accountServiceClient"
import { normalizeTag } from "../../utils/normalizeTag"
import { lookup } from "../runtime/lookup"
import type { QueryFactory } from "../runtime/query"
import { within } from "../runtime/runtime"
import { derived, type ReadonlyStore } from "../store/store"
import { requireTupleField, type RegistrationPageChain } from "./registrationFacts"
import type { SignupStash } from "./signupStash"

export interface NamePage {
  config: { accountServiceUrl: string }
  chain: Pick<RegistrationPageChain, "oxideTuple">
}

export type NameAvailability = "available" | "reserved" | "blocked" | "blocked-reserved" | "unknown"

export function nameIsUnavailable(
  status: NameAvailability,
  { resuming, allowBlocked = false }: { resuming: boolean; allowBlocked?: boolean },
): boolean {
  const blocked = status === "blocked" || status === "blocked-reserved"
  const reserved = status === "reserved" || status === "blocked-reserved"
  return (blocked && !allowBlocked) || (reserved && !resuming)
}

const DEBOUNCE_MS = 350
const TIMEOUT_MS = 2000

function isStatus(value: unknown): value is "available" | "reserved" | "blocked" {
  return value === "available" || value === "reserved" || value === "blocked"
}

const accountServiceReader = (config: NamePage["config"]) =>
  new AccountServiceClient(config.accountServiceUrl, { readOnly: true, timeoutMs: TIMEOUT_MS })

export type NameProbe = { status: NameAvailability; grantValid: boolean; grantBound: boolean }

async function readAvailability(page: NamePage, handle: string, grantToken?: string) {
  const bare = normalizeTag(handle)
  if (bare === null) throw new WalletError("name.invalid", handle)
  const tuple = await page.chain.oxideTuple.read()
  const nameHash = composeWireNameHash(bare, requireTupleField(tuple, "ensDomain"))
  return accountServiceReader(page.config).availableNameDetails(nameHash, grantToken)
}

export async function drawTag({ config, chain }: NamePage): Promise<DrawnNameResponse> {
  const tuple = await chain.oxideTuple.read()
  return new AccountServiceClient(config.accountServiceUrl, { readOnly: true }).drawName(
    requireTupleField(tuple, "ensDomain"),
  )
}

export async function routeGrantIsCurrent(page: NamePage, handle: string, token: string) {
  const details = await readAvailability(page, handle, token)
  if (!isStatus(details.status)) throw new WalletError("name.statusUnread", String(details.status))
  return details.grantValid === true || details.grantBound === true
}

export async function probeNameAvailability(
  page: NamePage,
  handle: string,
  grantToken?: string,
  signal?: AbortSignal,
): Promise<NameProbe> {
  const unknown: NameProbe = { status: "unknown", grantValid: false, grantBound: false }
  try {
    const { status, blocked, grantValid, grantBound } = await within(
      readAvailability(page, handle, grantToken),
      "name availability",
      { ms: TIMEOUT_MS, signal },
    )
    if (!isStatus(status)) return unknown
    const availability =
      status === "reserved" && blocked ? "blocked-reserved" : blocked ? "blocked" : status
    return {
      status: availability,
      grantValid: grantValid === true,
      grantBound: grantBound === true,
    }
  } catch {
    return unknown
  }
}

export type NameCheck = NameProbe & { checking: boolean }

export interface NameKey {
  handle: string
  grantToken?: string
}

const UNKNOWN: NameProbe = { status: "unknown", grantValid: false, grantBound: false }

export type ProbePage = NamePage & { query: QueryFactory }

export function nameProbes(page: ProbePage) {
  return page.query<[string, string | undefined], NameProbe>("nameProbe", {
    load: (handle, grantToken, signal) => probeNameAvailability(page, handle, grantToken, signal),
    stale: 0,
  })
}

export function nameCheck(page: ProbePage, key: ReadonlyStore<NameKey | undefined>) {
  const same = (a?: NameKey, b?: NameKey) =>
    a?.handle === b?.handle && a?.grantToken === b?.grantToken
  const stable = derived([key], (k) => k, same)
  const probes = nameProbes(page)
  const probe = lookup(stable, (k) => probes(k.handle, k.grantToken), { delayMs: DEBOUNCE_MS })
  const answer = derived([probe], (p) =>
    p.status === "answered" && p.key ? { key: p.key, probe: p.value } : undefined,
  )
  const check = derived(
    [stable, answer],
    (k, a): NameCheck =>
      a && same(a.key, k) ? { ...a.probe, checking: false } : { ...UNKNOWN, checking: !!k },
  )
  return {
    check,
    answer,
    start(signal: AbortSignal) {
      const off = probe.subscribe(() => {})
      signal.addEventListener("abort", off)
    },
  }
}

export type TagField = NameCheck & { typed: string; handle: string | null; grantToken?: string }

export function tagField<S>(
  page: ProbePage,
  typed: ReadonlyStore<string>,
  { signup, routeHandle }: { signup: Pick<SignupStash, "state">; routeHandle?: string },
  state: ReadonlyStore<S>,
  probing: (state: S) => boolean,
) {
  const entry = derived([typed, signup.state], (text, { grant }) => {
    const handle = normalizeTag(text)
    const routed = handle !== null && handle === routeHandle && grant?.handle === handle
    return { typed: text, handle, grantToken: routed ? grant.token : undefined }
  })
  const names = nameCheck(
    page,
    derived([entry, state], ({ handle, grantToken }, s) =>
      handle !== null && probing(s) ? { handle, grantToken } : undefined,
    ),
  )
  const field = derived([entry, names.check], (e, check): TagField => ({ ...e, ...check }))
  return { field, start: names.start }
}

export interface TagRule {
  resuming: boolean
  boundGrantOwner: boolean
  held?: boolean
}

export function tagSubmit(
  { handle, grantToken, status, checking, grantValid, grantBound }: TagField,
  { resuming, boundGrantOwner, held = false }: TagRule,
) {
  const recoverBoundGrant = Boolean(grantToken && grantBound && !boundGrantOwner)
  const allowBlocked = Boolean(grantToken && (grantValid || (grantBound && boundGrantOwner)))
  const grantUnverified = Boolean(grantToken && status === "unknown" && !checking)
  const taken = nameIsUnavailable(status, { resuming, allowBlocked })
  const valid = handle !== null
  const submittable =
    valid && (!taken || recoverBoundGrant) && !checking && !grantUnverified && !held
  return { valid, recoverBoundGrant, allowBlocked, grantUnverified, submittable }
}
