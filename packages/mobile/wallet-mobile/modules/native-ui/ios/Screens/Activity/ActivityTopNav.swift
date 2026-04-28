import SwiftUI

struct ActivityTopNav: View {
    var title: String = "Activity"
    var onBack: () -> Void = {}
    var onFilter: () -> Void = {}

    var body: some View {
        TopNavBar(
            title: title,
            leading: {
                TopNavIconButton(systemName: "arrow.left", accessibilityLabel: "Back", action: onBack)
            },
            trailing: {
                TopNavIconButton(systemName: "slider.horizontal.3", accessibilityLabel: "Filter", action: onFilter)
            }
        )
    }
}
