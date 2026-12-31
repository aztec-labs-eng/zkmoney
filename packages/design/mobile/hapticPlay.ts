import type * as Haptics from "expo-haptics"

/**
 * The app's haptics, one meaning each. `success`: something the person asked for is done, or money
 * arrived. `failure`: it failed. `caught`: the scanner locked on a code. `held`: a press and hold
 * registered. `crossed`: a finger dragging a pick passed onto another choice. `toggleOn` and
 * `toggleOff`: a switch changed, on Android only, since iOS's switch plays its own.
 */
export type Haptic =
  | "success"
  | "failure"
  | "caught"
  | "held"
  | "crossed"
  | "toggleOn"
  | "toggleOff"

/**
 * How a haptic plays: one of UIKit's feedback generators, or one of Android's
 * `HapticFeedbackConstants`, by its name in expo-haptics. UIKit's selection generator has one tick.
 */
export type HapticPlay =
  | { notification: keyof typeof Haptics.NotificationFeedbackType }
  | { impact: keyof typeof Haptics.ImpactFeedbackStyle }
  | { selection: true }
  | { android: keyof typeof Haptics.AndroidHaptics }

const IOS: Record<Haptic, HapticPlay | undefined> = {
  success: { notification: "Success" },
  failure: { notification: "Error" },
  caught: { impact: "Medium" },
  held: { impact: "Medium" },
  crossed: { selection: true },
  toggleOn: undefined,
  toggleOff: undefined,
}

/** Each haptic's constant, and the Android API level that added it. */
const ANDROID: Record<Haptic, readonly [keyof typeof Haptics.AndroidHaptics, number]> = {
  success: ["Confirm", 30],
  failure: ["Reject", 30],
  caught: ["Confirm", 30],
  held: ["Long_Press", 3],
  crossed: ["Segment_Tick", 34],
  toggleOn: ["Toggle_On", 34],
  toggleOff: ["Toggle_Off", 34],
}

/**
 * How `haptic` plays on `os` at `version`, React Native's `Platform.OS` and `Platform.Version`, or
 * nothing. Below a constant's API level Android plays nothing rather than a stand-in, as Android's
 * guidance asks, and expo-haptics would reject the constant.
 */
export function hapticPlay(
  haptic: Haptic,
  os: string,
  version: number | string,
): HapticPlay | undefined {
  if (os === "ios") return IOS[haptic]
  if (os !== "android") return undefined
  const [constant, since] = ANDROID[haptic]
  return Number(version) >= since ? { android: constant } : undefined
}

/**
 * Says for each value a Store drives whether its haptic plays: once for each new key, and never for
 * the key it starts at, so a moment already on screen when a view mounts plays nothing. A key that
 * comes back after no key plays nothing again.
 */
export function onceEach(start: string | undefined) {
  let last = start
  return (key: string | undefined) => {
    if (key === undefined || key === last) return false
    last = key
    return true
  }
}
