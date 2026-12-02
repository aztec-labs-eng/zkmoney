import * as Haptics from "expo-haptics"
import { useEffect, useState } from "react"
import { AppState, Platform } from "react-native"
import { hapticPlay, onceEach, type Haptic } from "./hapticPlay"

/**
 * Plays `kind`: UIKit's feedback generators on iOS, and Android's `HapticFeedbackConstants` through
 * `performHapticFeedback`, so both follow the phone's haptics setting. A haptic is a request the
 * phone may drop, so one that fails to play is no failure to report.
 */
export function haptic(kind: Haptic) {
  const play = hapticPlay(kind, Platform.OS, Platform.Version)
  if (!play) return
  const played =
    "notification" in play
      ? Haptics.notificationAsync(Haptics.NotificationFeedbackType[play.notification])
      : "impact" in play
      ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle[play.impact])
      : Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics[play.android])
  void played.catch(() => {})
}

/**
 * Plays `kind` as a value a Store drives turns to a new `key`, while the app is in front: once for
 * each key, so a render or a remount never plays it twice. With no `kind` it takes the key and plays
 * nothing, for a moment the person can't see.
 */
export function useHaptic(key: string | undefined, kind: Haptic | undefined) {
  const [plays] = useState(() => onceEach(key))
  useEffect(() => {
    if (plays(key) && kind && AppState.currentState === "active") haptic(kind)
  }, [plays, key, kind])
}
