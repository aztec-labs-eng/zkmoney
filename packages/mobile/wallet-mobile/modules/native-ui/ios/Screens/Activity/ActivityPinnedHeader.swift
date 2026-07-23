import SwiftUI

struct ActivityPinnedHeader: View {
    @Binding var searchText: String
    @Binding var activeFilter: ActivityFilter?
    var showBack: Bool = true
    var onBack: () -> Void = {}
    var onFilter: () -> Void = {}

    static let height: CGFloat = 196

    var body: some View {
        VStack(spacing: 16) {
            ActivityTopNav(
                showBack: showBack,
                onBack: onBack,
                onFilter: onFilter
            )

            VStack(spacing: 16) {
                ActivitySearchBar(text: $searchText)
                    .padding(.horizontal, 24)

                ActivityFilterPills(activeFilter: $activeFilter)
            }
        }
        .padding(.bottom, 32)
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.85)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }
}

// MARK: - Preview

private struct ActivityPinnedHeaderPreviewHost: View {
    @State private var searchText: String = ""
    @State private var activeFilter: ActivityFilter? = nil

    var body: some View {
        ZStack(alignment: .top) {
            AppTheme.backgroundGradient.ignoresSafeArea()
            ActivityPinnedHeader(
                searchText: $searchText,
                activeFilter: $activeFilter,
                onBack: { print("back") },
                onFilter: { print("filter") }
            )
        }
    }
}

#Preview("Interactive") {
    ActivityPinnedHeaderPreviewHost()
}
