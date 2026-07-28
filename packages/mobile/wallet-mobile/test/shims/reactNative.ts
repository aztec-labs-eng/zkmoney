export const Alert = {
  alert: () => undefined,
}

export const Linking = {
  openURL: async () => undefined,
}

export const Platform = {
  OS: "ios",
  // A supported (>= 18.4) version so passkey create/recover tests run under the
  // real "PRF-available" path rather than the unknown-version fallback. Tests
  // that exercise the iOS 18.4 PRF floor mutate this per-case.
  Version: "18.4",
  select: <T>(options: Partial<Record<string, T>>): T | undefined =>
    options.ios ?? options.default,
}

export const Share = {
  share: async () => ({ action: "sharedAction" }),
  sharedAction: "sharedAction",
  dismissedAction: "dismissedAction",
}

export const StyleSheet = {
  create: <T extends Record<string, unknown>>(styles: T): T => styles,
  flatten: <T>(style: T): T => style,
  hairlineWidth: 1,
  absoluteFill: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
}

