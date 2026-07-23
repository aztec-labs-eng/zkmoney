import SwiftUI

/// View model for the "Request money by paylink" screen (Figma nodes 7406:7050
/// form / 7406:7051 result). All fields are pushed from React; the view is a
/// dumb renderer. The form-input `@State` (amount / note / expiry) lives in the
/// ContentView, not here — only the generated-link result data crosses the
/// bridge.
///
/// Colocated with `ReceiveMoneyLinkContentView` (and free of any
/// `ExpoModulesCore` import) so the standalone PreviewApp can compile the
/// screen — see `modules/native-ui/PreviewApp/README.md`.
class ReceiveMoneyLinkViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// "form" (collect amount/note/expiry) | "result" (QR + share/copy).
    @Published var step: String = "form"
    /// The user's own pay-to identity, e.g. "honktheg00se.zk.money".
    @Published var userAddress: String = ""
    /// Full generated link the QR encodes (set by React after "Create link").
    @Published var linkUrl: String = ""
    /// Truncated link for display, e.g. "honktheg00se.zk.money/(...)".
    @Published var linkDisplay: String = ""
    /// Result details rows (formatted by React).
    @Published var amountLabel: String = ""
    @Published var note: String = ""
    @Published var expiryLabel: String = ""
    /// Shows the "~5 min (test)" expiry row; the 0-day sentinel only maps to a
    /// real 5-min window in dev builds, so the row must stay hidden elsewhere.
    @Published var showTestExpiryOption: Bool = false
}
