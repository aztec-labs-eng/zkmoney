/**
 * The single source of mock data for the campaign front end.
 *
 * Nothing in this app talks to a backend yet, so every dynamic value the UI renders is
 * defined here. The exported types are the de-facto contract a backend has to fulfil:
 * replacing this module with real fetches should be the only integration work needed.
 * Real definitions land in ULT-453.
 */

/** The two roles an address can resolve to. Priority order: `pastZkMoney` outranks `aztecSale`. */
export type RoleId = "pastZkMoney" | "aztecSale"

/** Roles in priority order. Drives the order tags are listed in the two-roles result. */
export const ROLES_BY_PRIORITY: readonly RoleId[] = ["pastZkMoney", "aztecSale"]

/** The signed-in user. `tag` is derived from the X handle, not stored separately. */
export interface CampaignUser {
  /** X handle, without the leading "@". */
  handle: string
}

/** Live queue standing, polled while Queue Actions is open. */
export interface QueueStatus {
  /** 1-based position in the waitlist. */
  position: number
  /** Spots gained in the current day, for the "You moved up +N spots today!" line. */
  spotsGainedToday: number
  /** Estimated days until invitation. */
  estimatedWaitDays: number
}

/** Landing-page counter: joins completed in a rolling 24-hour window. */
export interface WaitlistStats {
  joinedLast24h: number
}

/** Result of looking up which roles an address holds. Never reports claim status — see `SignOutcome`. */
export type RoleLookupResult = { kind: "notFound" } | { kind: "found"; roles: readonly RoleId[] }

/**
 * Outcome of the signature attempt.
 *
 * `alreadyClaimed` can only surface here, never from a lookup: the claim is detected by a
 * nullifier check that runs against the signature, so nothing before signing can predict it.
 */
export type SignOutcome = "verified" | "signatureFailed" | "alreadyClaimed"

/** Running referral tally for the "Invite friends" row. */
export interface ReferralStatus {
  joinedCount: number
}

export const MOCK_USER: CampaignUser = { handle: "honktheg00se" }

export const MOCK_QUEUE_STATUS: QueueStatus = {
  position: 4032,
  spotsGainedToday: 241,
  estimatedWaitDays: 4,
}

export const MOCK_WAITLIST_STATS: WaitlistStats = { joinedLast24h: 1200 }

export const MOCK_REFERRAL_STATUS: ReferralStatus = { joinedCount: 3 }

/** A test address and everything the backend would report about it. */
export interface AddressFixture {
  address: string
  /** Empty means the lookup finds no role. */
  roles: readonly RoleId[]
  claimed?: boolean
}

/**
 * The addresses with a known outcome, keyed by the state they exercise, so the dev harness and
 * docs can name an outcome rather than a hex string. Any address outside this table resolves to
 * `notFound`, which is what makes that state reachable by typing anything else.
 */
export const ADDRESS_FIXTURES: Record<string, AddressFixture> = {
  oneRole: { address: "0x4a888F23d7D6b4a1c9E8f0B2d5A7c3E10E3da6A9", roles: ["pastZkMoney"] },
  oneRoleAztec: { address: "0x7C222b91E4a05F38d6b7c1908e2fA4d3b81c5E70", roles: ["aztecSale"] },
  twoRoles: {
    address: "0x2b555D0c7E91a4F83b6D2c5089aE13f7c40b9D62",
    roles: ["pastZkMoney", "aztecSale"],
  },
  alreadyClaimed: {
    address: "0x9F111a8D3c50bE27F4a9d61837C2eb05a7D34F18",
    roles: ["pastZkMoney", "aztecSale"],
    claimed: true,
  },
  notFound: { address: "0x0000000000000000000000000000000000000000", roles: [] },
}

function findFixture(address: string): AddressFixture | undefined {
  const value = address.trim().toLowerCase()
  return Object.values(ADDRESS_FIXTURES).find((fixture) => fixture.address.toLowerCase() === value)
}

/** Roles held by `address`, ignoring claim status. */
export function lookupRoles(address: string): RoleLookupResult {
  const roles = findFixture(address)?.roles
  return roles?.length ? { kind: "found", roles } : { kind: "notFound" }
}

/** Whether `address` has already been claimed. Mirrors the nullifier check done at signing. */
export function isAddressClaimed(address: string): boolean {
  return findFixture(address)?.claimed === true
}

/** How long the fake lookup and signing steps take, so their pending states are visible. */
export const MOCK_LATENCY_MS = { lookup: 500, signing: 1600 } as const
