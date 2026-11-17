import { requireOptionalNativeModule, type NativeModule } from "expo"

type Events = {
  /** A universal link opened the app. It carries nothing: the link goes to the page alone. */
  onLink(): void
}

/** The universal links iOS opens the app with, which only the wallet page reads. */
declare class WalletLinksModule extends NativeModule<Events> {
  /**
   * Hands the link the app was last opened with to the page's `openLink`, and resolves with the
   * page's reply. Null when no link waits. Rejects when the page cannot answer.
   */
  open(): Promise<string | null>
  /** Opens the link the page read last in Safari, where the web wallet takes it. */
  openInBrowser(): Promise<void>
}

/** Null on Android, which has no app links yet. */
export default requireOptionalNativeModule<WalletLinksModule>("WalletLinks")
