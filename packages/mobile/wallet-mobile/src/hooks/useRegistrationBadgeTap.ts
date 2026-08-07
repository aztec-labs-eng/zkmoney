/**
 * Tap behavior for the registration status badge: an explanation + manual retry while
 * escalated, and the re-claim path after a terminal failure — a fresh random tag claimed through
 * the same session (the L1 account and L2 wallet are unaffected; only the name is).
 *
 * Both terminal phases need a DIFFERENT name. `failed_taken` lost the race for it, and
 * `failed_terminal` means the claim-attempts budget — keyed on (device, name) — is spent, so
 * only a fresh name has budget left.
 */

import { useCallback } from "react"
import { Alert } from "react-native"
import { generate } from "random-words"
import { normalizeTag, type PendingRegistrationRecord } from "@obsidion/front-core"

import { claimRandomTag, toOnboardingTagResult } from "../onboarding/claimRandomTag"
import { recordPasskeyIdentityMapping } from "../platform/passkey/passkeyIdentityMapping"
import { recordCurrentWalletIdentityTag } from "../profile/currentWalletIdentity"
import type { RegistrationSnapshot } from "./useRegistrationState"
import { useOxideAccountRegistration, useOxideRegistrationResume } from "./useOxideAccountRegistration"
import { logger } from "@/utils/logger"

function randomTag(): string {
  const words = generate({ exactly: 2, minLength: 3, maxLength: 6 }) as string[]
  return words.join("-")
}

export function useRegistrationBadgeTap(snapshot: RegistrationSnapshot) {
  const resume = useOxideRegistrationResume()
  const register = useOxideAccountRegistration()

  const reclaim = useCallback(
    async (record: PendingRegistrationRecord) => {
      try {
        const result = await claimRandomTag({
          preferredTag: randomTag(),
          register: async (tag) => toOnboardingTagResult(await register(tag), tag),
          generateTag: randomTag,
        })
        if (result.status === "already_registered") {
          Alert.alert(
            "Your account already has a tag",
            "This wallet already holds a name on-chain. Open your profile to re-enter it.",
          )
          return
        }
        if (result.status === "exhausted") {
          Alert.alert("Tag not available", "Those were taken too — tap the badge to try again.")
          return
        }
        await recordCurrentWalletIdentityTag({ l2Address: record.l2Address, tag: result.tag })
        await recordPasskeyIdentityMapping({
          l2Address: record.l2Address,
          usertag: normalizeTag(result.tag),
        })
      } catch (err) {
        logger.warn("[RegistrationBadge] re-claim failed:", err)
        Alert.alert("Couldn't claim your tag", "Please try again in a moment.")
      }
    },
    [register],
  )

  return useCallback(() => {
    const { state, record } = snapshot
    if (state === "pending" || state === "escalated") {
      Alert.alert(
        state === "pending" ? "Registering your tag" : "Still registering",
        state === "pending"
          ? "This usually takes about a minute. It keeps going in the background whenever the " +
              "app is open."
          : "Your tag registration is taking longer than usual (the network may be congested). " +
              "It keeps retrying in the background whenever the app is open.",
        [
          { text: "OK", style: "cancel" },
          // Force past the backoff gate — this is an explicit user retry.
          { text: "Check now", onPress: () => void resume({ force: true }) },
        ],
      )
      return
    }
    if (state === "failed" && record) {
      const taken = record.phase === "failed_taken"
      Alert.alert(
        taken ? "Tag not available" : "Registration failed",
        taken
          ? `@${record.tag} was claimed by someone else before your registration completed. ` +
              "Your wallet and funds are unaffected — claim a new tag to continue."
          : `We couldn't finish registering @${record.tag}. Your wallet and funds are ` +
              "unaffected — claim a different tag to continue.",
        [
          { text: "Not now", style: "cancel" },
          { text: "Claim new tag", onPress: () => void reclaim(record) },
        ],
      )
    }
  }, [snapshot, resume, reclaim])
}
