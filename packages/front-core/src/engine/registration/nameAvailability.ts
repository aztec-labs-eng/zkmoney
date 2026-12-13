/** Live name policy and grant status while a tag is typed. `/domain/sign` remains authoritative. */
import { bestEffort, WalletError } from "@obsidion/core/errors"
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
import type { PageChainCore } from "../page/pageChain"

/** What a tag probe reads: the account service's URL and the deployment's ENS domain. */
export interface NamePage {
  config: { accountServiceUrl: string }
  chain: Pick<RegistrationPageChain, "oxideTuple"> & Pick<PageChainCore, "resolveTag">
}

/** `registered`: the Registry already holds the tag, which the claim server's answer does not say. */
export type NameAvailability =
  | "available"
  | "reserved"
  | "blocked"
  | "blocked-reserved"
  | "registered"
  | "unknown"

/** The probe cannot identify a reservation holder. */
export function nameIsUnavailable(
  status: NameAvailability,
  { resuming, allowBlocked = false }: { resuming: boolean; allowBlocked?: boolean },
): boolean {
  const blocked = status === "blocked" || status === "blocked-reserved"
  const reserved = status === "reserved" || status === "blocked-reserved"
  return status === "registered" || (blocked && !allowBlocked) || (reserved && !resuming)
}

const DEBOUNCE_MS = 350
// A type-ahead spinner must not outlast the user's patience on a dead network.
const TIMEOUT_MS = 2000

function isStatus(value: unknown): value is "available" | "reserved" | "blocked" {
  return value === "available" || value === "reserved" || value === "blocked"
}

/** Credential-free: the probe is an open route, and typing a name must not need keys. */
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

/** A tag the claim server draws for a visitor with no passkey yet, with the grant its claim spends. */
export async function drawTag({ config, chain }: NamePage): Promise<DrawnNameResponse> {
  const tuple = await chain.oxideTuple.read()
  return new AccountServiceClient(config.accountServiceUrl, { readOnly: true }).drawName(
    requireTupleField(tuple, "ensDomain"),
  )
}

/** A route grant is usable until revoked, including after it is bound to a passkey. */
export async function routeGrantIsCurrent(page: NamePage, handle: string, token: string) {
  const details = await readAvailability(page, handle, token)
  if (!isStatus(details.status)) throw new WalletError("name.statusUnread", String(details.status))
  return details.grantValid === true || details.grantBound === true
}

/** Fold the tag before probing; failures read as unknown with no validated grant. */
export async function probeNameAvailability(
  page: NamePage,
  handle: string,
  grantToken?: string,
  signal?: AbortSignal,
): Promise<NameProbe> {
  const unknown: NameProbe = { status: "unknown", grantValid: false, grantBound: false }
  try {
    // The tuple read counts against the same deadline as the request. The claim server answers for
    // reservations only, so the Registry says whether the tag is already someone's.
    const [{ status, blocked, grantValid, grantBound }, registry] = await within(
      Promise.all([
        readAvailability(page, handle, grantToken),
        // A failed Registry read leaves the claim server's answer.
        bestEffort(
          "name.statusUnread",
          page.chain.resolveTag(handle, { fresh: false, signIn: false }),
        ),
      ]),
      "name availability",
      { ms: TIMEOUT_MS, signal },
    )
    if (registry && registry.status !== "notFound") return { ...unknown, status: "registered" }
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

/** A tag's answer, plus whether one is still being worked out. */
export type NameCheck = NameProbe & { checking: boolean }

/** A tag to probe, with the grant its probe validates. */
export interface NameKey {
  handle: string
  grantToken?: string
}

const UNKNOWN: NameProbe = { status: "unknown", grantValid: false, grantBound: false }

/** What a tag check reads: the probe's page and its query constructor. */
export type ProbePage = NamePage & { query: QueryFactory }

/** The claim server's answer for a tag and grant. Each new reader probes afresh. */
export function nameProbes(page: ProbePage) {
  return page.query<[string, string | undefined], NameProbe>("nameProbe", {
    load: (handle, grantToken, signal) => probeNameAvailability(page, handle, grantToken, signal),
    stale: 0,
  })
}

/**
 * The probe of the tag being typed; `key` is undefined while there is nothing to check. `check`
 * reads "checking" from a key's change until its own answer lands, so the debounce and the request
 * show as one spinner. Each typed tag is probed afresh. `start` probes until `signal` aborts.
 */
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
    /** The last answer, with the key it answers; unset while a probe is due. */
    answer,
    start(signal: AbortSignal) {
      const off = probe.subscribe(() => {})
      signal.addEventListener("abort", off)
    },
  }
}

/** A tag step's field: what is typed, its folded tag, the route grant for it, and its check. */
export type TagField = NameCheck & { typed: string; handle: string | null; grantToken?: string }

/**
 * The tag field over what is typed. A stashed grant rides along for the route's own tag, and the
 * tag is probed while `probing` holds of `state`.
 */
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
  /** The step's payment cannot cover the account yet. */
  held?: boolean
}

/**
 * What a tag step offers on its field. The probe knows a tag is held, never by whom: a resume may
 * continue through its own hold, and only a live route grant through the blocklist.
 */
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
