import SwiftUI

final class ActivityViewModel: ObservableObject {
    @Published var transactions: [HomeTransaction] = []
    @Published var activeFilter: ActivityFilter? = nil
    /// `false` hides the top-nav back chevron (tab presentation has no back stack).
    @Published var showsBackButton: Bool = true
    /// Driven by the RN side via the `isRefreshing` prop; keeps the
    /// pull-to-refresh spinner visible while the JS reload runs.
    @Published var isRefreshing: Bool = false
    /// First chain scan on a fresh device still running; the list shows skeleton rows.
    @Published var isSyncing: Bool = false
}
