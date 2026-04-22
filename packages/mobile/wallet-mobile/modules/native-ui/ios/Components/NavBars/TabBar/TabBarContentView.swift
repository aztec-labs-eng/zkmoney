import SwiftUI

struct TabConfig: Codable {
    let name: String
    let label: String
    let icon: String // icon key: "home", "send", "activity"
}

struct TabBarContentView: View {
    @ObservedObject var viewModel: TabBarViewModel

    var onTabPress: ((String) -> Void)?

    var body: some View {
        HStack(spacing: 16) {
            ForEach(viewModel.tabs, id: \.name) { tab in
                let isFocused = tab.name == viewModel.activeTab

                Button(action: {
                    if !isFocused {
                        let impact = UIImpactFeedbackGenerator(style: .light)
                        impact.impactOccurred()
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
                    .frame(width: 80, height: 55)
                    .modifier(ConditionalLiquidGlassCapsuleModifier(
                        isActive: isFocused,
                        fallbackColor: AppTheme.tabBarActiveBackground
                    ))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(4)
        .frame(width: 280, height: 63)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: Color.white.opacity(0.1),
            shadowColor: .black.opacity(0.1),
            shadowRadius: 8
        ))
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

class TabBarViewModel: ObservableObject {
    @Published var activeTab: String = "index"
    @Published var tabs: [TabConfig] = []
}
