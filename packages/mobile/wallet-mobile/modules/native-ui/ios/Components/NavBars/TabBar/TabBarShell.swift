import SwiftUI

/// Full-bleed positioning + visibility wrapper for `TabBarContentView`.
///
/// Previously these concerns lived on the React side (an absolute-positioned
/// `<View>` with `bottom: 10, width: 340, height: 63` plus a `tabBarHidden`
/// short-circuit that returned `null`). Moving them into SwiftUI lets the
/// pill bar own its own placement and animate the hide / show transition
/// instead of popping in and out of the React tree.
///
/// The shell fills whatever frame the React host gives it (typically the
/// bottom ~100pt slot of the screen) and positions the `TabBarContentView`
/// at the bottom-center with a 10pt safe-edge margin. Empty area inside the
/// shell is non-interactive so taps fall through to the screen below — pair
/// with `pointerEvents="box-none"` on the React wrapper.
struct TabBarShell: View {
    @ObservedObject var viewModel: TabBarViewModel
    var onTabPress: ((String) -> Void)?

    /// Horizontal inset from the screen edges to the pill. Figma's
    /// `menu` pill is 378pt wide on a 402pt frame → 12pt each side; the
    /// pill stretches to fill `screen − 2·sidePadding`.
    private let sidePadding: CGFloat = 12
    /// Gap between the pill and the bottom of its slot. Matches Figma's
    /// 24pt bottom margin under the `menu` pill.
    private let bottomPadding: CGFloat = 24
    /// Slide distance for the hide transition — enough to clear the home
    /// indicator area even on devices with the largest safe-area inset.
    private let hideTranslation: CGFloat = 120
    /// Pill bar uses a `Capsule`; the auto corner radius is half its height
    /// (63pt → 31.5pt). Using the same radius on the gradient's clip shape
    /// makes its bottom sweep follow the pill's outline.
    private let pillCornerRadius: CGFloat = 31.5

    var body: some View {
        ZStack(alignment: .bottom) {
            // Dark gradient fade above the pill — matches Figma's
            // `bg-gradient-to-b from-[rgba(0,0,0,0)] to-[84.135%]
            // to-[rgba(0,0,0,0.9)]` so the tab bar visually separates from
            // scrolling content behind it. Constrained to the pill width
            // so it reads as a localized halo around the bar instead of a
            // screen-wide dark stripe.
            LinearGradient(
                stops: [
                    .init(color: Color.clear, location: 0),
                    .init(color: Color.black.opacity(0.45), location: 0.84135),
                    .init(color: Color.black.opacity(0.45), location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .padding(.horizontal, sidePadding)
            .clipShape(RoundedRectangle(cornerRadius: pillCornerRadius))
            .padding(.bottom, bottomPadding)
            // Soft blur on the halo so the clip edge reads as a glow that
            // blends into the screen background instead of a hard-edged
            // dark band above the pill.
            .blur(radius: 12)
            .allowsHitTesting(false)
            .opacity(viewModel.isHidden ? 0 : 1)
            .animation(.spring(response: 0.35, dampingFraction: 0.85),
                       value: viewModel.isHidden)

            TabBarContentView(viewModel: viewModel, onTabPress: onTabPress)
                .padding(.horizontal, sidePadding)
                .padding(.bottom, bottomPadding)
                .offset(y: viewModel.isHidden ? hideTranslation : 0)
                .opacity(viewModel.isHidden ? 0 : 1)
                .animation(.spring(response: 0.35, dampingFraction: 0.85),
                           value: viewModel.isHidden)
                // SwiftUI's `.opacity(0)` doesn't disable hit-testing, and
                // `.offset` only moves the rendered position — the layout
                // frame (and in some configurations the hit-test region)
                // stays at the bottom of the screen. Without this gate, a
                // "hidden" tab bar still steals touches from screens that
                // overlay it (e.g. ContactDetail's Send/Request action bar
                // and the amount-entry chips), which is invisible in Xcode
                // Previews but reproduces on a real device.
                .allowsHitTesting(!viewModel.isHidden)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Preview

#Preview("Visible") {
    let vm = TabBarViewModel()
    vm.activeTab = "index"
    vm.tabs = [
        TabConfig(name: "index", label: "Home", icon: "house.fill"),
        TabConfig(name: "activity", label: "Activity", icon: "clock.fill"),
        TabConfig(name: "payments", label: "Payments", icon: "arrow.up.arrow.down"),
        TabConfig(name: "profile", label: "Profile", icon: "person.crop.circle.fill"),
    ]
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        TabBarShell(
            viewModel: vm,
            onTabPress: { name in print("tab_press_\(name)") }
        )
    }
}

#Preview("Hidden") {
    let vm = TabBarViewModel()
    vm.activeTab = "index"
    vm.tabs = [
        TabConfig(name: "index", label: "Home", icon: "house.fill"),
        TabConfig(name: "activity", label: "Activity", icon: "clock.fill"),
    ]
    vm.isHidden = true
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        TabBarShell(viewModel: vm)
    }
}
