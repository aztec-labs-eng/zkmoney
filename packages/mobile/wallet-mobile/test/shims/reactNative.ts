export const Alert = {
  alert: () => undefined,
}

export const Linking = {
  openURL: async () => undefined,
}

export const Platform = {
  OS: "ios",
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
}

