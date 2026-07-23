import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react"
import Constants from "expo-constants"
import { AccountStorage, useAccountContext } from "@obsidion/front-core"
import { DEMO_SECURITY_LEVEL_DEFAULT, PROFILE_REFERRAL } from "../config"
import { computeSecurityLevel } from "./computeSecurityLevel"
import {
  currentWalletIdentityFromProfile,
  emptyCurrentWalletIdentity,
  hydrateCurrentWalletIdentity,
} from "./currentWalletIdentity"
import { UserProfileStorage } from "./UserProfileStorage"
import { PasskeyIdentityMapStore } from "../platform/passkey/PasskeyIdentityMapStore"
import {
  CurrentWalletIdentity,
  PersistedUserProfile,
  SecurityItemStatus,
  SecurityLevel,
  UserProfileSettings,
} from "./types"

interface UserProfileContextValue {
  /** True until `UserProfileStorage.load()` resolves for the current account. */
  loading: boolean
  /** App/profile settings. `undefined` when `loading` is true OR no account is active. */
  profileSettings: UserProfileSettings | undefined
  /** Wallet identity used by send/receive/deposit/XMTP flows. */
  currentWalletIdentity: CurrentWalletIdentity
  /**
   * Persists profile/settings fields. Rejects on storage failure so callers can
   * revert optimistic UI state.
   */
  saveProfileSettings: (partial: Partial<PersistedUserProfile>) => Promise<void>
}

interface LoadedPersistedProfile {
  l2Address: string
  profile: PersistedUserProfile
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
  const [persistedState, setPersistedState] = useState<LoadedPersistedProfile | undefined>(
    undefined,
  )

  useEffect(() => {
    if (!l2Address) {
      setLoading(true)
      setPersistedState(undefined)
      return
    }

    let cancelled = false
    setLoading(true)
    setPersistedState(undefined)

    const storage = UserProfileStorage.get(l2Address)
    const unsubLoaded = storage.onLoaded((p) => {
      if (cancelled) return
      setPersistedState({ l2Address, profile: { ...p } })
      setLoading(false)
    })
    const unsubChanged = storage.onChanged((p) => {
      if (cancelled) return
      setPersistedState({ l2Address, profile: { ...p } })
    })

    void (async () => {
      await hydrateCurrentWalletIdentity({
        l2Address,
        storage,
        // Direct reverse-lookup, else recover a migrated account: the same passkey now backs a new
        // L2 address, so rebind the user's (constant) tag to this address and return it. The
        // active credentialId pins the rebind to this account's own entry.
        keychainTagResolver: async (addr) => {
          const map = PasskeyIdentityMapStore.get()
          const direct = await map.findByL2Address(addr)
          if (direct?.usertag) return direct.usertag
          const credentialId = (await AccountStorage.get().getWebAuthnDataForCurrentAccount())
            ?.credentialId
          return map.rebindUsertagToAddress(addr, credentialId)
        },
      })
    })()

    return () => {
      cancelled = true
      unsubLoaded()
      unsubChanged()
    }
  }, [l2Address])

  const saveProfileSettings = useCallback(
    async (partial: Partial<PersistedUserProfile>) => {
      if (!l2Address) throw new Error("No active account")
      const storage = UserProfileStorage.get(l2Address)
      await storage.save(partial)
    },
    [l2Address],
  )

  const persisted =
    persistedState && persistedState.l2Address === l2Address ? persistedState.profile : undefined

  const profileSettings = useMemo<UserProfileSettings | undefined>(() => {
    if (!persisted || !l2Address) return undefined
    return buildProfileSettings(
      persisted,
      l2Address,
      securityLevelOverride ?? DEMO_SECURITY_LEVEL_DEFAULT,
    )
  }, [persisted, l2Address, securityLevelOverride])

  const currentWalletIdentity = useMemo<CurrentWalletIdentity>(() => {
    if (!persisted || !l2Address) return emptyCurrentWalletIdentity()
    return currentWalletIdentityFromProfile(l2Address, persisted)
  }, [persisted, l2Address])

  const value = useMemo<UserProfileContextValue>(
    () => ({
      loading,
      profileSettings,
      currentWalletIdentity,
      saveProfileSettings,
    }),
    [loading, profileSettings, currentWalletIdentity, saveProfileSettings],
  )

  return <UserProfileContext.Provider value={value}>{children}</UserProfileContext.Provider>
}

export function useUserProfile(): UserProfileContextValue {
  const ctx = useContext(UserProfileContext)
  if (!ctx) throw new Error("useUserProfile must be used within a UserProfileProvider")
  return ctx
}

export function useCurrentWalletIdentity(): CurrentWalletIdentity {
  return useUserProfile().currentWalletIdentity
}

function buildProfileSettings(
  p: PersistedUserProfile,
  l2Address: string,
  override: SecurityLevel | null,
): UserProfileSettings {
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
export function computeSecurityHasIssues(profileSettings: UserProfileSettings): boolean {
  const { security } = profileSettings
  return (
    security.passkey.needsAttention ||
    security.email.needsAttention ||
    security.biometrics.needsAttention ||
    security.secretKeyBackup.needsAttention ||
    security.signingKeyBackup.needsAttention
  )
}
