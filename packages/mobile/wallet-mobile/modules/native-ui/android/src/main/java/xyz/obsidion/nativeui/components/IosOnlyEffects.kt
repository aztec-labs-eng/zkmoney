package xyz.obsidion.nativeui.components

/**
 * N/A on Android — records the two iOS-only UIKit workarounds under
 * ios/Components/Effects/ that intentionally have no Compose port:
 *
 * - `DisableScrollViewTouchDelay.swift`: disables `UIScrollView.delaysContentTouches`
 *   so SwiftUI buttons inside scroll views highlight immediately. Compose
 *   scrollables have no equivalent touch delay; press indication is immediate.
 *
 * - `ScrollDismissesKeyboardCompat.swift`: back-deploys
 *   `scrollDismissesKeyboard(.immediately)` to iOS 15. On Android use
 *   `Modifier.imeNestedScroll()` / soft-input pan behaviour or dismiss the
 *   keyboard from scroll callbacks where a screen needs it.
 */
private val IOS_ONLY_EFFECTS_DOC = Unit
