import SwiftUI

struct ActivityTopNav: View {
    var title: String = "Activity"
    var showBack: Bool = true
    var onBack: () -> Void = {}
    var onFilter: () -> Void = {}

    var body: some View {
        TopNavBar(
            title: title,
            leading: {
                if showBack {
                    TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: onBack)
                }
            },
            trailing: {
                // Filter button intentionally hidden — no filter UI is wired up yet.
                // TopNavIconButton(systemName: "slider.horizontal.3", accessibilityLabel: "Filter", action: onFilter)
                EmptyView()
            }
        )
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack(alignment: .top) {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityTopNav(
            title: "Activity",
            onBack: { print("back") },
            onFilter: { print("filter") }
        )
    }
}
