import { requireNativeModule, type NativeModule } from "expo"

type Events = {
  /** A link opened the app. It carries nothing: the link goes to the page alone. */
  onLink(): void
  /** On Android, the person tapped an alert of the background check. */
  onAlert(): void
}

/**
 * The links the phone opens the app with, which only the wallet page reads (internal-docs/mobile/README.md,
 * "Links"). The native module holds the link that arrived last until the page answers it, then the
 * one the page answered until `done` or `openInBrowser`.
 */
declare class WalletLinksModule extends NativeModule<Events> {
  /**
   * Hands the link that arrived last, else the one the page answered last, to the page's
   * `openLink`, and resolves with the page's reply. Null when no link is held, or when a newer
   * link arrived while the page read this one, which the app then asks for. Rejects when the page
   * cannot answer, and the link stays held.
   */
  open(): Promise<string | null>
  /** Forgets the link the page answered last: the person closed what it opened, or its claim settled. */
  done(): Promise<void>
  /** Opens the link the page answered last in the phone's browser, and forgets it. */
  openInBrowser(): Promise<void>
  /**
   * The id in Notifications of the entry whose alert the person tapped last, once. Absent on
   * platforms without background checks.
   */
  takeAlert?(): Promise<string | null>
}

export default requireNativeModule<WalletLinksModule>("WalletLinks")
