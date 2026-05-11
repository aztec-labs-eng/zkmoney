import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react"
import Constants from "expo-constants"
import { useAccountContext } from "@obsidion/front-core"
import { DEMO_SECURITY_LEVEL_DEFAULT, PROFILE_REFERRAL } from "../config"
import { computeSecurityLevel } from "./computeSecurityLevel"
import { UserProfileStorage } from "./UserProfileStorage"
import {
  PersistedUserProfile,
  SecurityItemStatus,
  SecurityLevel,
  UserProfile,
} from "./types"

interface UserProfileContextValue {
  /** True until `UserProfileStorage.load()` resolves for the current account. */
  loading: boolean
  /** `undefined` when `loading` is true OR no account is active. */
  profile: UserProfile | undefined
  /**
   * Persists `partial` and updates the aggregated profile. Rejects on storage
   * failure so the caller can revert optimistic UI state.
   */
  save: (partial: Partial<PersistedUserProfile>) => Promise<void>
}

const UserProfileContext = createContext<UserProfileContextValue | undefined>(undefined)

export interface UserProfileProviderProps {
  children: ReactNode
  /**
   * Optional override for testing or dev QA — forces `security.level` to this
   * value regardless of signals. Independent of `DEMO_SECURITY_LEVEL_DEFAULT`.
   */
  securityLevelOverride?: SecurityLevel | null
}

export function UserProfileProvider({ children, securityLevelOverride }: UserProfileProviderProps) {
  const { obsidionAccount } = useAccountContext()

  const l2Address = useMemo(() => {
    if (!obsidionAccount) return undefined
    try {
      return obsidionAccount.getAddress().toString()
    } catch {
      return undefined
    }
  }, [obsidionAccount])

  const [loading, setLoading] = useState<boolean>(true)
  const [persisted, setPersisted] = useState<PersistedUserProfile | undefined>(undefined)

  useEffect(() => {
    if (!l2Address) {
      setLoading(true)
      setPersisted(undefined)
      return
    }

    let cancelled = false
    setLoading(true)

    const storage = UserProfileStorage.get(l2Address)
    const unsubLoaded = storage.onLoaded((p) => {
      if (cancelled) return
      setPersisted({ ...p })
      setLoading(false)
    })
    const unsubChanged = storage.onChanged((p) => {
      if (cancelled) return
      setPersisted({ ...p })
    })

    void storage.load()

    return () => {
      cancelled = true
      unsubLoaded()
      unsubChanged()
    }
  }, [l2Address])

  const save = useCallback(
    async (partial: Partial<PersistedUserProfile>) => {
      if (!l2Address) throw new Error("No active account")
      const storage = UserProfileStorage.get(l2Address)
      await storage.save(partial)
    },
    [l2Address],
  )

  const profile = useMemo<UserProfile | undefined>(() => {
    if (!persisted || !l2Address) return undefined
    return buildProfile(persisted, l2Address, securityLevelOverride ?? DEMO_SECURITY_LEVEL_DEFAULT)
  }, [persisted, l2Address, securityLevelOverride])

  const value = useMemo<UserProfileContextValue>(() => ({ loading, profile, save }), [loading, profile, save])

  return <UserProfileContext.Provider value={value}>{children}</UserProfileContext.Provider>
}

export function useUserProfile(): UserProfileContextValue {
  const ctx = useContext(UserProfileContext)
  if (!ctx) throw new Error("useUserProfile must be used within a UserProfileProvider")
  return ctx
}

function buildProfile(
  p: PersistedUserProfile,
  l2Address: string,
  override: SecurityLevel | null,
): UserProfile {
  const passkeyEnrolled = true
  const emailConnected = p.email !== undefined

  const passkey: SecurityItemStatus = {
    enrolled: passkeyEnrolled,
    needsAttention: !passkeyEnrolled,
  }
  const email: SecurityItemStatus = {
    connected: emailConnected,
    needsAttention: !emailConnected,
  }
  const biometrics: SecurityItemStatus = {
    enrolled: true,
    needsAttention: false,
  }
  const secretKeyBackup: SecurityItemStatus = {
    backed: p.secretKeyBackup,
    needsAttention: !p.secretKeyBackup,
  }
  const signingKeyBackup: SecurityItemStatus = {
    backed: p.signingKeyBackup,
    needsAttention: !p.signingKeyBackup,
  }

  const level = computeSecurityLevel(
    {
      passkeyEnrolled,
      secretKeyBackup: p.secretKeyBackup,
      signingKeyBackup: p.signingKeyBackup,
    },
    override,
  )

  return {
    identity: {
      tag: p.tag,
      l2Address,
      avatarUri: p.avatarUri,
      email: p.email,
      zkPassportState: p.zkPassportState,
      xAccountState: p.xAccountState,
      xHandle: p.xHandle,
    },
    visibility: { discoverable: p.discoverable },
    notifications: { enabled: p.notificationsEnabled },
    security: { level, passkey, email, biometrics, secretKeyBackup, signingKeyBackup },
    referral: PROFILE_REFERRAL,
    appInfo: {
      version: (Constants.expoConfig?.version as string | undefined) ?? "0.0.0",
    },
  }
}

/** True if the security row on the Profile root should render a warning indicator. */
export function computeSecurityHasIssues(profile: UserProfile): boolean {
  const { security } = profile
  return (
    security.passkey.needsAttention ||
    security.email.needsAttention ||
    security.biometrics.needsAttention ||
    security.secretKeyBackup.needsAttention ||
    security.signingKeyBackup.needsAttention
  )
}
