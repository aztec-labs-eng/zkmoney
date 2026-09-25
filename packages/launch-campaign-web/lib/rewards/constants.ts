// Reward action types and their points. The queue position function factors the sum of a user's
// reward points into their spot. Seeded into reward_action_type by migration 0005; the test suite
// asserts the seed matches this list, so edit both together.

export interface RewardActionType {
  id: RewardActionTypeId
  label: string
  points: number
}

export type RewardActionTypeId =
  | "share-tag-on-x"
  | "follow-on-x"
  | "past-zkmoney-user"
  | "aztec-token-sale-participant"
  | "enable-push-notifications"
  | "add-email"
  | "invite-signup"

// Weights follow the campaign spec's queue-jump ladder: past zk.money largest, Aztec sale large,
// each referral that reserved a tag medium (stacks by the dedupe index), notifications and the
// share small (once each). Values here must match the migration-seeded catalogue (0005 + 0014 +
// 0019).
export const REWARD_ACTION_TYPES: RewardActionType[] = [
  { id: "share-tag-on-x", label: "Share your tag on X", points: 100 },
  { id: "follow-on-x", label: "Follow us on X", points: 100 },
  { id: "past-zkmoney-user", label: "Past zk.money user", points: 750 },
  { id: "aztec-token-sale-participant", label: "Aztec token sale participant", points: 500 },
  { id: "enable-push-notifications", label: "Enable web push notifications", points: 50 },
  { id: "add-email", label: "Add email address", points: 50 },
  { id: "invite-signup", label: "Invited friend reserved a tag", points: 250 },
]

export const REWARD_ACTION_TYPE_IDS = REWARD_ACTION_TYPES.map((t) => t.id)

/** Queue score points-per-signup-slot: a user's score is their sign-up rank times this, minus
 * their reward points, ranked ascending. Every this-many net points earned passes one person. */
export const QUEUE_SPREAD_FACTOR = 100

/** People who came through a user's invite links and reserved a tag; this many earn the tag. */
export const FRIENDS_FOR_FREE_TAG = 1

/** A user's admission: a 1-based queue position until an operator grants access. */
export type AdmissionState =
  | { status: "queued"; queuePosition: number }
  | { status: "granted"; queuePosition: null }

/** What GET /api/admission answers: the admission plus how many invited friends reserved a tag,
 * so the queue screens count against FRIENDS_FOR_FREE_TAG without a reload. */
export type AdmissionPoll = AdmissionState & { friendsReserved: number }

export type AdmissionStatus = AdmissionState["status"]

/** Actions the client may self-report via POST /api/actions/:action. The rest are awarded
 * server-side (proof verification, an invited friend's reservation, contact-email save, push
 * subscription upload). */
export const CLIENT_ASSERTED_ACTIONS: RewardActionTypeId[] = ["share-tag-on-x"]
