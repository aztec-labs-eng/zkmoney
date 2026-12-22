import { currentIsInAppBrowser } from "@obsidion/passkey-web"

export function markInAppBrowser(root: HTMLElement = document.documentElement): void {
  if (currentIsInAppBrowser()) root.dataset.inAppBrowser = ""
}
