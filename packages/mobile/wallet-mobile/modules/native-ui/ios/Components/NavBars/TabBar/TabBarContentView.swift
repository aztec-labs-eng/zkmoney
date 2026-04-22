import SwiftUI

struct TabConfig: Codable {
    let name: String
    let label: String
    let icon: String // icon key: "home", "send", "activity"
}

/// Bottom tab bar with a single liquid-glass "slider" that animates between
/// tab positions. Tap a tab to switch (snappy spring), or drag the slider
/// horizontally to scrub between tabs (snaps to the nearest on release).
struct TabBarContentView: View {
    @ObservedObject var viewModel: TabBarViewModel

    var onTabPress: ((String) -> Void)?

    @State private var dragTranslation: CGFloat = 0
    @State private var isDragging: Bool = false
    @State private var lastCrossedIndex: Int = -1

    private let interTabSpacing: CGFloat = 16
    private let innerPadding: CGFloat = 4
    private let tabHeight: CGFloat = 55
    private let barHeight: CGFloat = 63
    private let dragMinDistance: CGFloat = 10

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
    }

    @ViewBuilder
    private func content(geo: GeometryProxy) -> some View {
        let metrics = layoutMetrics(width: geo.size.width)
        let activeIndex = currentActiveIndex
        let baseOffset = metrics.offset(forTabAt: activeIndex)
        let liveOffset = baseOffset + (isDragging ? dragTranslation : 0)
        let clampedOffset = clamp(offset: liveOffset, metrics: metrics)
        let visualActiveIndex = metrics.nearestIndex(to: clampedOffset)

        ZStack(alignment: .topLeading) {
            // Sliding active indicator — single liquid glass capsule that moves
            // between tab positions.
            slidingIndicator(width: metrics.tabWidth)
                .offset(x: clampedOffset, y: innerPadding)
                .animation(.spring(response: 0.35, dampingFraction: 0.85), value: viewModel.activeTab)
                .animation(.interactiveSpring(response: 0.18, dampingFraction: 0.9), value: dragTranslation)

            // Tab buttons (no individual backgrounds — the slider above is the
            // only chrome).
            HStack(spacing: interTabSpacing) {
                ForEach(Array(viewModel.tabs.enumerated()), id: \.element.name) { idx, tab in
                    tabButton(tab: tab, isFocused: idx == visualActiveIndex)
                }
            }
            .padding(innerPadding)
        }
        .contentShape(Rectangle())
        .simultaneousGesture(dragGesture(metrics: metrics, baseOffset: baseOffset))
    }

    // MARK: - Slider + tab button

    private func slidingIndicator(width: CGFloat) -> some View {
        Color.clear
            .frame(width: width, height: tabHeight)
            .modifier(ConditionalLiquidGlassCapsuleModifier(
                isActive: true,
                fallbackColor: AppTheme.tabBarActiveBackground
            ))
            .allowsHitTesting(false)
    }

    private func tabButton(tab: TabConfig, isFocused: Bool) -> some View {
        Button(action: {
            if tab.name != viewModel.activeTab {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                onTabPress?(tab.name)
            }
        }) {
            VStack(spacing: 2) {
                tabIcon(for: tab.icon, focused: isFocused)
                    .frame(width: 24, height: 24)

                Text(tab.label)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(isFocused ? .white : AppTheme.inactiveTabText)
            }
            .frame(maxWidth: .infinity)
            .frame(height: tabHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: - Gesture

    private func dragGesture(metrics: LayoutMetrics, baseOffset: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: dragMinDistance)
            .onChanged { value in
                if !isDragging {
                    isDragging = true
                    lastCrossedIndex = currentActiveIndex
                }
                dragTranslation = value.translation.width

                let crossingIdx = metrics.nearestIndex(to: clamp(offset: baseOffset + dragTranslation, metrics: metrics))
                if crossingIdx != lastCrossedIndex {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    lastCrossedIndex = crossingIdx
                }
            }
            .onEnded { value in
                let predictedOffset = baseOffset + value.predictedEndTranslation.width
                let landedIdx = metrics.nearestIndex(to: clamp(offset: predictedOffset, metrics: metrics))
                let landedTab = viewModel.tabs[safe: landedIdx]?.name

                isDragging = false
                dragTranslation = 0
                lastCrossedIndex = -1

                if let landedTab, landedTab != viewModel.activeTab {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    onTabPress?(landedTab)
                }
            }
    }

    // MARK: - Layout helpers

    private struct LayoutMetrics {
        let count: Int
        let tabWidth: CGFloat
        let unitWidth: CGFloat
        let leadingOffset: CGFloat

        func offset(forTabAt index: Int) -> CGFloat {
            return leadingOffset + unitWidth * CGFloat(index)
        }

        func nearestIndex(to offset: CGFloat) -> Int {
            guard count > 0, unitWidth > 0 else { return 0 }
            let raw = (offset - leadingOffset) / unitWidth
            return min(max(0, Int(raw.rounded())), count - 1)
        }
    }

    private func layoutMetrics(width: CGFloat) -> LayoutMetrics {
        let count = viewModel.tabs.count
        let availableWidth = max(0, width - innerPadding * 2)
        let totalSpacing = interTabSpacing * CGFloat(max(0, count - 1))
        let tabWidth = count > 0 ? max(0, (availableWidth - totalSpacing) / CGFloat(count)) : 0
        return LayoutMetrics(
            count: count,
            tabWidth: tabWidth,
            unitWidth: tabWidth + interTabSpacing,
            leadingOffset: innerPadding
        )
    }

    private func clamp(offset: CGFloat, metrics: LayoutMetrics) -> CGFloat {
        let minOffset = metrics.leadingOffset
        let maxOffset = metrics.offset(forTabAt: max(0, metrics.count - 1))
        return min(max(minOffset, offset), maxOffset)
    }

    private var currentActiveIndex: Int {
        viewModel.tabs.firstIndex(where: { $0.name == viewModel.activeTab }) ?? 0
    }

    @ViewBuilder
    private func tabIcon(for key: String, focused: Bool) -> some View {
        let color = focused ? Color.white : AppTheme.inactiveTabText
        switch key {
        case "house.fill":
            HomeIconShape()
                .fill(color)
                .frame(width: 18, height: 18)
        case "paperplane.fill":
            SendIconShape()
                .fill(color)
                .frame(width: 19, height: 17)
        case "clock.fill":
            ClockIconShape()
                .fill(color)
                .frame(width: 21, height: 21)
        default:
            Image(systemName: key)
                .font(.system(size: 18, weight: .medium))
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
}
