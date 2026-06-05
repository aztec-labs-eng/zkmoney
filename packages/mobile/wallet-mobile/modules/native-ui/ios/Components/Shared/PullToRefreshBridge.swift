import SwiftUI
import UIKit

/// Pure-SwiftUI pull-to-refresh detector. Avoids `UIRefreshControl`
/// entirely — that approach put the spinner at the scroll view's top
/// edge (behind our `HomeTopBar` overlay) and could leave the scroll
/// view in a stuck pulled-down state when the host SwiftUI layout
/// fought UIKit's contentInset adjustments on iOS 17+.
///
/// Usage: drop a `PullToRefreshAnchor` as the first child of a
/// `ScrollView` whose parent declares a `.coordinateSpace(name:)`. The
/// anchor watches its own `minY` in that coordinate space; once the
/// user drags it past `threshold`, it fires `onRefresh` (debounced via
/// `hasFired` so it can only re-arm after the scroll returns to rest).
///
/// The spinner itself is owned by the host view — render a
/// `ProgressView` (or any custom indicator) wherever you want it to
/// appear, gated on whatever loading flag the refresh action drives.
struct PullToRefreshAnchor: View {
    let threshold: CGFloat
    let coordinateSpace: String
    let isRefreshing: Bool
    let onRefresh: (() -> Void)?

    @State private var hasFired = false

    var body: some View {
        GeometryReader { proxy in
            Color.clear.preference(
                key: PullOffsetKey.self,
                value: proxy.frame(in: .named(coordinateSpace)).minY
            )
        }
        .frame(height: 0)
        .onPreferenceChange(PullOffsetKey.self) { offset in
            handleOffsetChange(offset)
        }
    }

    private func handleOffsetChange(_ offset: CGFloat) {
        // Re-arm once the user returns to rest. Without this the
        // refresh would only ever fire once per app launch.
        if offset < 1 {
            hasFired = false
            return
        }
        // Fire once per pull past the threshold, only if we aren't
        // already mid-refresh (otherwise the user could trigger a
        // second load before the first one resolves and we'd race the
        // PXE — the same class of bug that broke the original
        // implementation).
        if offset > threshold, !hasFired, !isRefreshing {
            hasFired = true
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            onRefresh?()
        }
    }
}

/// Preference key for bubbling the anchor's scroll-space `minY` up to
/// `PullToRefreshAnchor`'s own `onPreferenceChange` handler.
private struct PullOffsetKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}
