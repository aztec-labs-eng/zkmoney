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

private struct TabContentWidthPreferenceKey: PreferenceKey {
    static var defaultValue: [Int: CGFloat] = [:]

    static func reduce(value: inout [Int: CGFloat], nextValue: () -> [Int: CGFloat]) {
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
    @State private var contentWidths: [Int: CGFloat] = [:]

    private let interTabSpacing: CGFloat = 16
    private let innerPadding: CGFloat = 4
    private let indicatorHorizontalPadding: CGFloat = 18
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
        let indicatorCenter = calculateIndicatorCenter(metrics: metrics)
        let visualActiveIndex = metrics.nearestIndex(toCenter: indicatorCenter)
        let indicatorIndex = isDragging ? selectedIndex : visualActiveIndex
        let indicatorWidth = metrics.indicatorWidth(forTabAt: indicatorIndex)
        let indicatorLeading = indicatorCenter - indicatorWidth / 2

        ZStack(alignment: .topLeading) {
            // Layer 0: sliding liquid-glass indicator.
            if #available(iOS 26, *) {
                GlassEffectContainer(spacing: 0) {
                    indicatorLayer(width: indicatorWidth, leading: indicatorLeading)
                }
                .zIndex(0)
            } else {
                indicatorLayer(width: indicatorWidth, leading: indicatorLeading)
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
            Color.clear
                .frame(width: indicatorWidth, height: tabHeight)
                .contentShape(Capsule())
                .offset(x: indicatorLeading, y: innerPadding)
                .gesture(dragGesture(metrics: metrics))
                .zIndex(2)
        }
        .contentShape(Rectangle())
        .coordinateSpace(name: tabBarCoordinateSpace)
        .onPreferenceChange(TabFramePreferenceKey.self) { frames in
            tabFrames = frames
        }
        .onPreferenceChange(TabContentWidthPreferenceKey.self) { widths in
            contentWidths = widths
        }
    }

    // MARK: - Slider + tab button

    private func slidingIndicator(width: CGFloat) -> some View {
        Color.clear
            .frame(width: width, height: tabHeight)
            .modifier(LiquidGlassCapsuleModifier(
                fallbackColor: AppTheme.tabBarActiveBackground,
                tintColor: .white,
                tintOpacity: 0.25
            ))
            .allowsHitTesting(false)
    }

    private func indicatorLayer(width: CGFloat, leading: CGFloat) -> some View {
        slidingIndicator(width: width)
            .offset(x: leading, y: innerPadding)
            .scaleEffect(isDragging ? CGSize(width: 1.3, height: 1.3) : CGSize(width: 1, height: 1))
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
            }
            .background(
                GeometryReader { proxy in
                    Color.clear.preference(
                        key: TabContentWidthPreferenceKey.self,
                        value: [index: proxy.size.width]
                    )
                }
            )
            .frame(maxWidth: .infinity)
            .frame(height: tabHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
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
        let contentWidths: [Int: CGFloat]
        let indicatorHorizontalPadding: CGFloat

        func indicatorWidth(forTabAt index: Int) -> CGFloat {
            let fallbackWidth = max(0, fallbackTabWidth - 10)
            let contentWidth = contentWidths[index].map { $0 + indicatorHorizontalPadding * 2 } ?? fallbackWidth
            let tabWidth = tabFrames[index]?.width ?? fallbackTabWidth
            return min(max(0, contentWidth), tabWidth)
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
            tabFrames: tabFrames,
            contentWidths: contentWidths,
            indicatorHorizontalPadding: indicatorHorizontalPadding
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
