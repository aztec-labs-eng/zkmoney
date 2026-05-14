import SwiftUI

struct ActivityPinnedHeader: View {
    @Binding var searchText: String
    @Binding var activeFilter: ActivityFilter?
    var onBack: () -> Void = {}
    var onFilter: () -> Void = {}

    static let height: CGFloat = 196

    var body: some View {
        VStack(spacing: 16) {
            ActivityTopNav(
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
            ActivityPinnedHeaderBackdrop()
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }
}

/// Re-paints the AuroraBackground colours behind the pinned header so the
/// violet / indigo / cyan wash stays visible above the scroll content, then
/// fades to clear at the bottom so scrolling content dissolves into the
/// header instead of showing through it. Mirrors the approach used on the
/// home top bar.
private struct ActivityPinnedHeaderBackdrop: View {
    var body: some View {
        ZStack {
            AppTheme.surfaceDark

            RadialGradient(
                colors: [Color(hex: "#9907FF").opacity(0.5), Color.clear],
                center: UnitPoint(x: 0.55, y: 0.05),
                startRadius: 0,
                endRadius: 480
            )

            RadialGradient(
                colors: [Color(hex: "#5349FF").opacity(0.4), Color.clear],
                center: UnitPoint(x: 0.50, y: 0.30),
                startRadius: 0,
                endRadius: 480
            )

            RadialGradient(
                colors: [Color(hex: "#0396FF").opacity(0.25), Color.clear],
                center: UnitPoint(x: 0.45, y: 0.55),
                startRadius: 0,
                endRadius: 480
            )
        }
        .mask(
            LinearGradient(
                stops: [
                    .init(color: .black, location: 0),
                    .init(color: .black, location: 0.85),
                    .init(color: .clear, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        )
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

#Preview {
    ActivityPinnedHeaderPreviewHost()
}
