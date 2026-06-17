import SwiftUI

struct TabConfig: Codable {
    let name: String
    let label: String
    let icon: String // icon key: "home", "send", "activity"
}

private struct TabFramePreferenceKey: PreferenceKey {
    static var defaultValue: [Int: CGRect] = [:]

    static func reduce(value: inout [Int: CGRect], nextValue: () -> [Int: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { $1 })
    }
}

/// Bottom tab bar with a single liquid-glass "slider" that animates between
/// tab positions. Tap a tab to switch (snappy spring), or drag the slider
/// horizontally to scrub between tabs (snaps to the nearest on release).
struct TabBarContentView: View {
    @ObservedObject var viewModel: TabBarViewModel

    var onTabPress: ((String) -> Void)?

    @State private var dragOffset: CGFloat = 0
    @State private var isDragging: Bool = false
    @State private var selectedIndex: Int = 0
    @State private var tabFrames: [Int: CGRect] = [:]

    /// Honors the system "Reduce Motion" accessibility setting (HIG: respect
    /// the user's motion preference). When on, the indicator's bounce/scale
    /// flourishes are suppressed in favor of a plain position change.
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let interTabSpacing: CGFloat = 16
    private let innerPadding: CGFloat = 4
    private let tabHeight: CGFloat = 55
    private let barHeight: CGFloat = 63
    private let tabBarCoordinateSpace = "TabBarContentView"

    var body: some View {
        GeometryReader { geo in
            content(geo: geo)
        }
        .frame(maxWidth: .infinity)
        .frame(height: barHeight)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: Color.white.opacity(0.1),
            shadowColor: .black.opacity(0.1),
            shadowRadius: 8
        ))
        .onAppear {
            syncSelectedIndex()
        }
        .onChange(of: viewModel.activeTab) { _ in
            syncSelectedIndex()
        }
        .onChange(of: viewModel.tabs.map(\.name)) { _ in
            syncSelectedIndex()
        }
    }

    @ViewBuilder
    private func content(geo: GeometryProxy) -> some View {
        let metrics = layoutMetrics(width: geo.size.width)
        let dragScale: CGFloat = (isDragging && !reduceMotion) ? 1.3 : 1.0
        let rawCenter = calculateIndicatorCenter(metrics: metrics)
        let visualActiveIndex = metrics.nearestIndex(toCenter: rawCenter)
        let indicatorIndex = isDragging ? selectedIndex : visualActiveIndex
        let indicatorWidth = metrics.indicatorWidth(forTabAt: indicatorIndex)
        // Keep the *scaled* indicator inside the bar's inner bounds — the
        // pill now fills the whole tab cell, so on the edge tabs the drag
        // scale-up would otherwise spill past the bar (and off-screen). The
        // scale grows around the center, so reserve half the scaled width on
        // each side. At rest (scale 1) this collapses to the tab centers, so
        // it's a no-op for taps.
        let scaledHalf = indicatorWidth * dragScale / 2
        let lowerCenter = innerPadding + scaledHalf
        let upperCenter = max(lowerCenter, geo.size.width - innerPadding - scaledHalf)
        let indicatorCenter = min(max(rawCenter, lowerCenter), upperCenter)
        let indicatorLeading = indicatorCenter - indicatorWidth / 2

        ZStack(alignment: .topLeading) {
            // Layer 0: sliding liquid-glass indicator.
            if #available(iOS 26, *) {
                GlassEffectContainer(spacing: 0) {
                    indicatorLayer(width: indicatorWidth, leading: indicatorLeading, scale: dragScale)
                }
                .zIndex(0)
            } else {
                indicatorLayer(width: indicatorWidth, leading: indicatorLeading, scale: dragScale)
                    .zIndex(0)
            }

            // Layer 1: tab buttons stay above the glass indicator.
            HStack(spacing: interTabSpacing) {
                ForEach(Array(viewModel.tabs.enumerated()), id: \.element.name) { idx, tab in
                    tabButton(tab: tab, index: idx, isFocused: idx == visualActiveIndex)
                }
            }
            .padding(innerPadding)
            .zIndex(1)

            // Layer 2: dedicated drag target for the indicator, separate from taps.
            // Hidden from assistive tech — the tab buttons (Layer 1) are the
            // real accessible controls; this transparent scrub target would
            // otherwise show up as a stray VoiceOver element.
            Color.clear
                .frame(width: indicatorWidth, height: tabHeight)
                .contentShape(Capsule())
                .offset(x: indicatorLeading, y: innerPadding)
                .gesture(dragGesture(metrics: metrics))
                .accessibilityHidden(true)
                .zIndex(2)
        }
        .contentShape(Rectangle())
        .coordinateSpace(name: tabBarCoordinateSpace)
        .onPreferenceChange(TabFramePreferenceKey.self) { frames in
            tabFrames = frames
        }
    }

    // MARK: - Slider + tab button

    @ViewBuilder
    private func slidingIndicator(width: CGFloat) -> some View {
        if #available(iOS 26, *) {
            Color.clear
                .frame(width: width, height: tabHeight)
                .glassEffect(.regular.tint(Color.white.opacity(0.3)), in: .capsule)
                .environment(\.colorScheme, .light)
                .allowsHitTesting(false)
        } else {
            // Pre-iOS-26 fallback: a real frosted-glass capsule. The shared
            // `LiquidGlassCapsuleModifier` fallback is a flat fill (no blur),
            // which reads as a plain grey pill — so the active tab is built
            // here from `.ultraThinMaterial` (iOS 15+) plus a subtle white
            // tint and hairline rim to match the iOS-26 glass.
            Capsule()
                .fill(.ultraThinMaterial)
                .frame(width: width, height: tabHeight)
                .overlay(Capsule().fill(Color.white.opacity(0.12)))
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.2), lineWidth: 1))
                .environment(\.colorScheme, .light)
                .allowsHitTesting(false)
        }
    }

    private func indicatorLayer(width: CGFloat, leading: CGFloat, scale: CGFloat) -> some View {
        slidingIndicator(width: width)
            .offset(x: leading, y: innerPadding)
            .scaleEffect(CGSize(width: scale, height: scale))
            .animation(.spring(response: 0.35, dampingFraction: 0.85), value: viewModel.activeTab)
            .animation(.interactiveSpring(response: 0.18, dampingFraction: 0.9), value: dragOffset)
            .animation(.spring(response: 0.22, dampingFraction: 0.78), value: isDragging)
    }

    private func tabButton(tab: TabConfig, index: Int, isFocused: Bool) -> some View {
        Button(action: {
            if index != selectedIndex {
                selectedIndex = index
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                onTabPress?(tab.name)
            }
        }) {
            VStack(spacing: 2) {
                tabIcon(for: tab.icon, focused: isFocused)
                    .frame(width: 24, height: 24)

                Text(tab.label)
                    .font(.scaledSen(12, weight: .medium, relativeTo: .caption))
                    .foregroundColor(isFocused ? .white : AppTheme.inactiveTabText)
                    // Keep the label on one line as Dynamic Type scales up,
                    // shrinking slightly rather than wrapping inside the pill.
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            }
            .frame(maxWidth: .infinity)
            .frame(height: tabHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // Expose each tab as a single, clearly-labeled control to VoiceOver,
        // and mark the active one `.isSelected` so it's announced as
        // "selected" — the decorative icon shapes carry no label of their own.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tab.label)
        .accessibilityAddTraits(isFocused ? [.isButton, .isSelected] : .isButton)
        .background(
            GeometryReader { proxy in
                Color.clear.preference(
                    key: TabFramePreferenceKey.self,
                    value: [index: proxy.frame(in: .named(tabBarCoordinateSpace))]
                )
            }
        )
    }

    // MARK: - Gesture

    private func dragGesture(metrics: LayoutMetrics) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                isDragging = true
                dragOffset = value.translation.width
            }
            .onEnded { _ in
                snapToNearestTab(metrics: metrics)
                isDragging = false
                dragOffset = 0
                UISelectionFeedbackGenerator().selectionChanged()
            }
    }

    private func calculateIndicatorCenter(metrics: LayoutMetrics) -> CGFloat {
        let selectedCenter = metrics.center(forTabAt: selectedIndex)
        return metrics.clampedCenter(selectedCenter + dragOffset)
    }

    private func snapToNearestTab(metrics: LayoutMetrics) {
        let landedIdx = metrics.nearestIndex(toCenter: calculateIndicatorCenter(metrics: metrics))
        guard let landedTab = viewModel.tabs[safe: landedIdx]?.name else { return }

        selectedIndex = landedIdx

        if landedTab != viewModel.activeTab {
            onTabPress?(landedTab)
        }
    }

    // MARK: - Layout helpers

    private struct LayoutMetrics {
        let count: Int
        let fallbackTabWidth: CGFloat
        let unitWidth: CGFloat
        let leadingOffset: CGFloat
        let tabFrames: [Int: CGRect]

        func indicatorWidth(forTabAt index: Int) -> CGFloat {
            // Figma fills the entire tab cell (`w-[80px] h-[55px]
            // rounded-[999px] bg-white/0.2`) for the active state, giving
            // generous padding around the icon + label. So the glass pill
            // spans the full tab width rather than hugging the content.
            return tabFrames[index]?.width ?? fallbackTabWidth
        }

        func center(forTabAt index: Int) -> CGFloat {
            if let frame = tabFrames[index] {
                return frame.midX
            }

            return leadingOffset + unitWidth * CGFloat(index) + fallbackTabWidth / 2
        }

        func nearestIndex(toCenter center: CGFloat) -> Int {
            guard count > 0 else { return 0 }

            return (0..<count).min { lhs, rhs in
                abs(center - self.center(forTabAt: lhs)) < abs(center - self.center(forTabAt: rhs))
            } ?? 0
        }

        func clampedCenter(_ center: CGFloat) -> CGFloat {
            guard count > 0 else { return center }

            let minCenter = self.center(forTabAt: 0)
            let maxCenter = self.center(forTabAt: count - 1)
            return min(max(minCenter, center), maxCenter)
        }
    }

    private func layoutMetrics(width: CGFloat) -> LayoutMetrics {
        let count = viewModel.tabs.count
        let availableWidth = max(0, width - innerPadding * 2)
        let totalSpacing = interTabSpacing * CGFloat(max(0, count - 1))
        let tabWidth = count > 0 ? max(0, (availableWidth - totalSpacing) / CGFloat(count)) : 0
        return LayoutMetrics(
            count: count,
            fallbackTabWidth: tabWidth,
            unitWidth: tabWidth + interTabSpacing,
            leadingOffset: innerPadding,
            tabFrames: tabFrames
        )
    }

    private var currentActiveIndex: Int {
        viewModel.tabs.firstIndex(where: { $0.name == viewModel.activeTab }) ?? 0
    }

    private func syncSelectedIndex() {
        let activeIndex = currentActiveIndex
        guard selectedIndex != activeIndex else { return }
        selectedIndex = activeIndex
    }

    @ViewBuilder
    private func tabIcon(for key: String, focused: Bool) -> some View {
        let color = focused ? Color.white : AppTheme.inactiveTabText
        switch key {
        case "house.fill":
            HomeIconShape()
                .fill(color)
                .frame(width: 22, height: 19.6)
        case "paperplane.fill":
            SendIconShape()
                .fill(color)
                .frame(width: 19, height: 17)
        case "clock.fill":
            HistoryClockIconShape()
                .fill(color, style: FillStyle(eoFill: true))
                .frame(width: 20, height: 20)
        case "arrow.up.arrow.down":
            PaymentsArrowsIconShape()
                .fill(color)
                .frame(width: 20, height: 18)
        case "person.crop.circle.fill", "person.fill":
            ProfileSilhouetteIconShape()
                .fill(color, style: FillStyle(eoFill: true))
                .frame(width: 16, height: 21)
        case "arrow.down":
            // Native glyph bbox is 15.556×16; frame at that aspect (not square)
            // so the arrow keeps its Figma proportions, like the sibling icons.
            ReceiveIconShape()
                .fill(color)
                .frame(width: 15.55638, height: 16)
        default:
            Image(systemName: key)
                .font(.appSectionHeadMedium)
                .foregroundColor(color)
        }
    }
}

private extension Array {
    subscript(safe index: Int) -> Element? {
        return indices.contains(index) ? self[index] : nil
    }
}

class TabBarViewModel: ObservableObject {
    @Published var activeTab: String = "index"
    @Published var tabs: [TabConfig] = []
    /// When true, the shell slides the tab bar off-screen and fades it out.
    /// Driven from React via the `isHidden` prop on `<NativeTabBarView>`
    /// (e.g. while a bottom sheet is open).
    @Published var isHidden: Bool = false
}

// MARK: - Preview

#Preview {
    let vm = TabBarViewModel()
    vm.activeTab = "index"
    vm.tabs = [
        TabConfig(name: "index", label: "Home", icon: "house.fill"),
        TabConfig(name: "send", label: "Send", icon: "paperplane.fill"),
        TabConfig(name: "activity", label: "Activity", icon: "clock.fill"),
    ]
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            TabBarContentView(
                viewModel: vm,
                onTabPress: { name in print("tab_press_\(name)") }
            )
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
    }
}
