import SwiftUI

struct HomeQuickAction: Identifiable {
    let id = UUID()
    let title: String
    let icon: Icon
    let action: () -> Void

    enum Icon {
        case asset(String)
        case systemSymbol(String)
    }

    init(title: String, assetName: String, action: @escaping () -> Void) {
        self.title = title
        self.icon = .asset(assetName)
        self.action = action
    }

    init(title: String, systemIcon: String, action: @escaping () -> Void) {
        self.title = title
        self.icon = .systemSymbol(systemIcon)
        self.action = action
    }
}

struct HomeQuickActionsRow: View {
    let actions: [HomeQuickAction]

    var body: some View {
        HStack(spacing: 24) {
            ForEach(actions) { action in
                Button(action: action.action) {
                    VStack(spacing: 8) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 15.69)
                                .fill(Color.white.opacity(0.03))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 15.69)
                                        .strokeBorder(Color.white.opacity(0.06), lineWidth: 1)
                                )

                            iconView(action.icon)
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: 70.5)
                        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)

                        Text(action.title)
                            .font(.appBodyMedium)
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("home-quick-action-\(action.title.lowercased())")
            }
        }
    }

    @ViewBuilder
    private func iconView(_ icon: HomeQuickAction.Icon) -> some View {
        switch icon {
        case .asset(let name):
            Image(name, bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 32, height: 32)
        case .systemSymbol(let name):
            Image(systemName: name)
                .font(.system(size: 24, weight: .regular))
                .foregroundColor(.white)
                .frame(width: 32, height: 32)
        }
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeQuickActionsRow(actions: [
            HomeQuickAction(title: "Send", systemIcon: "paperplane.fill", action: { print("send") }),
            HomeQuickAction(title: "Receive", systemIcon: "qrcode", action: { print("receive") }),
            HomeQuickAction(title: "Deposit", systemIcon: "arrow.down.circle.fill", action: { print("deposit") }),
            HomeQuickAction(title: "Withdraw", systemIcon: "arrow.up.circle.fill", action: { print("withdraw") }),
        ])
        .padding(20)
    }
}
