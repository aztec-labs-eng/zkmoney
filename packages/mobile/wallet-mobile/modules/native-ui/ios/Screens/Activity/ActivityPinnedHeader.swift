import SwiftUI

struct ActivityPinnedHeader: View {
    @Binding var searchText: String
    @Binding var activeFilter: ActivityFilter?
    var onBack: () -> Void = {}
    var onFilter: () -> Void = {}

    static let height: CGFloat = 180

    var body: some View {
        VStack(spacing: 16) {
            ActivityTopNav(
                onBack: onBack,
                onFilter: onFilter
            )

            VStack(spacing: 8) {
                ActivitySearchBar(text: $searchText)
                    .padding(.horizontal, 24)

                ActivityFilterPills(activeFilter: $activeFilter)
            }
        }
        .padding(.bottom, 16)
    }
}
