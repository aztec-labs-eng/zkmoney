/**
 * Tap behavior for the registration status badge: an explanation + manual retry while
 * escalated, and the re-claim path after a lost name race — a fresh random tag claimed through
 * the same optimistic session (the L1 account and L2 wallet are unaffected; only the name is).
 */

import { useCallback } from "react"
import { Alert } from "react-native"
import { generate } from "random-words"
import {
  normalizeTag,
  type PendingRegistrationRecord,
  type RegistrationUiState,
} from "@obsidion/front-core"

import { recordPasskeyIdentityMapping } from "../platform/passkey/passkeyIdentityMapping"
import { recordCurrentWalletIdentityTag } from "../profile/currentWalletIdentity"
import { useOxideAccountRegistration, useOxideRegistrationResume } from "./useOxideAccountRegistration"
import { logger } from "@/utils/logger"

function randomTag(): string {
  const words = generate({ exactly: 2, minLength: 3, maxLength: 6 }) as string[]
  return words.join("-")
}

export function useRegistrationBadgeTap(snapshot: {
  state: RegistrationUiState
  record: PendingRegistrationRecord | null
}) {
  const resume = useOxideRegistrationResume()
  const register = useOxideAccountRegistration()

  // Re-claim after a terminal failure. `failed_taken` lost the name → a fresh random tag;
  // `failed_terminal` (name still unclaimed) → retry the SAME tag.
  const reclaim = useCallback(
    async (record: PendingRegistrationRecord) => {
      const tag = record.phase === "failed_terminal" ? record.tag : randomTag()
      try {
        const outcome = await register(tag)
        if (outcome.status === "taken") {
          Alert.alert("Tag not available", "That one was taken too — tap the badge to try again.")
          return
        }
        if (outcome.status === "registered" || outcome.status === "submitted") {
          await recordCurrentWalletIdentityTag({ l2Address: record.l2Address, tag })
          await recordPasskeyIdentityMapping({ l2Address: record.l2Address, usertag: normalizeTag(tag) })
        }
      } catch (err) {
        logger.warn("[RegistrationBadge] re-claim failed:", err)
        Alert.alert("Couldn't claim your tag", "Please try again in a moment.")
      }
    },
    [register],
  )

  return useCallback(() => {
    const { state, record } = snapshot
    if (state === "escalated") {
      Alert.alert(
        "Still registering",
        "Your tag registration is taking longer than usual (the network may be congested). " +
          "It keeps retrying in the background whenever the app is open.",
        [
          { text: "OK", style: "cancel" },
          // Force past the backoff gate — this is an explicit user retry.
          { text: "Retry now", onPress: () => void resume({ force: true }) },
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
          : `We couldn't finish registering @${record.tag}, but the tag is still free. ` +
              "Your wallet and funds are unaffected — tap to try again.",
        [
          { text: "Not now", style: "cancel" },
          { text: taken ? "Claim new tag" : "Retry", onPress: () => void reclaim(record) },
        ],
      )
    }
  }, [snapshot, resume, reclaim])
}
