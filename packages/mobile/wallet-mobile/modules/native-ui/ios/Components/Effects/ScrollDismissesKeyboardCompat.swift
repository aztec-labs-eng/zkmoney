import SwiftUI

/// iOS-15-friendly wrapper around `.scrollDismissesKeyboard(_:)`. The system
/// API ships in iOS 16, but the app's deployment target is iOS 15.1, so a raw
/// call site is a compile error on that floor. This modifier no-ops on
/// iOS 15 (the keyboard simply doesn't auto-dismiss on scroll) and forwards
/// to the real API on iOS 16+.
enum ScrollDismissesKeyboardCompatMode {
    case immediately
    case interactively
    case never
}

private struct ScrollDismissesKeyboardCompatModifier: ViewModifier {
    let mode: ScrollDismissesKeyboardCompatMode

    func body(content: Content) -> some View {
        if #available(iOS 16.0, *) {
            switch mode {
            case .immediately:
                content.scrollDismissesKeyboard(.immediately)
            case .interactively:
                content.scrollDismissesKeyboard(.interactively)
            case .never:
                content.scrollDismissesKeyboard(.never)
            }
        } else {
            content
        }
    }
}

extension View {
    /// Drop-in replacement for `.scrollDismissesKeyboard(_:)` that compiles on
    /// the iOS 15.1 deployment target. On iOS 16+ it forwards to the system
    /// API; on iOS 15 it's a no-op.
    func scrollDismissesKeyboardCompat(_ mode: ScrollDismissesKeyboardCompatMode) -> some View {
        modifier(ScrollDismissesKeyboardCompatModifier(mode: mode))
    }
}
