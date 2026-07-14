export type SecurityLevel = "low" | "medium" | "high"

export type ZkPassportState = "unverified" | "verified"
export type XAccountState = "unlinked" | "linked"

export interface CurrentWalletIdentity {
  /** Lowercase tag without leading `@`; empty when unavailable/not-loaded. */
  tag: string
  /** `@tag` when a tag is known; empty otherwise. */
  handle: string
  /** Display name derived from tag until profile owns a separate name field. */
  name: string
  /** Hex AztecAddress for the active account, if one is available. */
  l2Address?: string
}

export type OpenExternalUrlKind =
  | "twitter"
  | "app-store"
  | "support"
  | "report-bug"
  | "suggest-feature"
  | "about"

export interface UserProfileIdentity {
  /** Lowercase tag without leading `@`. `undefined` means the user has not claimed a tag yet. */
  tag?: string
  /** Hex AztecAddress. */
  l2Address: string
  /** Reserved for avatar upload; null in Session 1. */
  avatarUri?: string
  /** `undefined` when no email has been connected. */
  email?: string
  zkPassportState: ZkPassportState
  xAccountState: XAccountState
  xHandle?: string
}

export interface UserProfileVisibility {
  discoverable: boolean
}

export interface UserProfileNotifications {
  enabled: boolean
}

export interface SecurityItemStatus {
  enrolled?: boolean
  connected?: boolean
  backed?: boolean
  needsAttention: boolean
}

export interface UserProfileSecurity {
  level: SecurityLevel
  passkey: SecurityItemStatus
  email: SecurityItemStatus
  biometrics: SecurityItemStatus
  secretKeyBackup: SecurityItemStatus
  signingKeyBackup: SecurityItemStatus
}

export interface UserProfileReferral {
  enabled: boolean
  amountLabel: string
  perInviteLabel: string
}

export interface UserProfileAppInfo {
  version: string
}

/**
 * Aggregated profile/settings shape threaded through every Profile native view.
 *
 * Structural allow-list: fields are booleans, enums, masked strings, or
 * metadata. Raw secret-key or credential material MUST NOT be added here.
 * The boundary is enforced by `types-secret-boundary.test.ts`.
 */
export interface UserProfileSettings {
  identity: UserProfileIdentity
  visibility: UserProfileVisibility
  notifications: UserProfileNotifications
  security: UserProfileSecurity
  referral: UserProfileReferral
  appInfo: UserProfileAppInfo
}

/** Signals consumed by `computeSecurityLevel`. */
export interface SecurityLevelSignals {
  passkeyEnrolled: boolean
  secretKeyBackup: boolean
  signingKeyBackup: boolean
}

/** Persisted shape of `UserProfileStorage`. Subset of `UserProfileSettings`. */
export interface PersistedUserProfile {
  tag?: string
  email?: string
  avatarUri?: string
  zkPassportState: ZkPassportState
  xAccountState: XAccountState
  xHandle?: string
  discoverable: boolean
  notificationsEnabled: boolean
  secretKeyBackup: boolean
  signingKeyBackup: boolean
}

export const DEFAULT_PERSISTED_USER_PROFILE: PersistedUserProfile = {
  tag: undefined,
  email: undefined,
  avatarUri: undefined,
  zkPassportState: "unverified",
  xAccountState: "unlinked",
  xHandle: undefined,
  discoverable: false,
  notificationsEnabled: false,
  secretKeyBackup: false,
  signingKeyBackup: false,
}
