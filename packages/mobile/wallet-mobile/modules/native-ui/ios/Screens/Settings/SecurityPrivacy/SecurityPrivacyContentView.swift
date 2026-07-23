import SwiftUI

enum SecurityLevelValue: String {
    case low
    case medium
    case high
    case unknown

    static func from(_ raw: String?) -> SecurityLevelValue {
        switch raw {
        case "low": return .low
        case "medium": return .medium
        case "high": return .high
        default: return .unknown
        }
    }

    var displayLabel: String {
        switch self {
        case .low: return "Low"
        case .medium: return "Medium"
        case .high: return "High"
        case .unknown: return "—"
        }
    }

    var displayColor: Color {
        switch self {
        case .low: return Color(hex: "#FF6B6B")
        case .medium: return Color(hex: "#F5C518")
        case .high: return Color(hex: "#3DDC84")
        case .unknown: return Color.white.opacity(0.5)
        }
    }

    /// Number of bars (out of 3) that should appear "filled".
    var filledBars: Int {
        switch self {
        case .low: return 1
        case .medium: return 2
        case .high: return 3
        case .unknown: return 0
        }
    }
}

class SecurityPrivacyViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var level: SecurityLevelValue = .unknown
    @Published var authenticationItems: [SecurityItemData] = []
    @Published var backupItems: [SecurityItemData] = []
    @Published var isRecovering: Bool = false
    @Published var recoveryStatus: String = ""
}

struct SecurityPrivacyContentView: View {
    @ObservedObject var viewModel: SecurityPrivacyViewModel

    var onBack: (() -> Void)?
    /// Key values: "passkey" | "email" | "biometrics" | "secret-key" | "signing-key"
    var onItemTap: ((String) -> Void)?
    var onBiometricsToggle: ((Bool) -> Void)?
    var onBackupAccountTap: (() -> Void)?

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 32) {
                    ScreenNavBar(title: "Security & Privacy", onLeading: { onBack?() })
                        .padding(.top, 8)
                    SecurityMeterView(level: viewModel.level, onTap: { onBackupAccountTap?() })
                    groupedCard(title: "Authentication methods", items: viewModel.authenticationItems)
                    groupedCard(title: "Backup methods", items: viewModel.backupItems)
                    recoveryStatusFooter
                    Color.clear.frame(height: 100)
                }
                .padding(.horizontal, 24)
            }
        }
    }

    private func groupedCard(title: String, items: [SecurityItemData]) -> some View {
        TitledGlassRowCard(title: title, horizontalPadding: 12, verticalPadding: 12) {
            ForEach(items) { item in
                SettingsRow(
                    customIcon: AnyView(IconCircleChrome { iconShape(for: item.key) }),
                    label: item.displayLabel,
                    disabled: item.key == "signing-key" && viewModel.isRecovering,
                    onTap: { onItemTap?(item.key) }
                ) {
                    HStack(spacing: 12) {
                        if item.needsAttention { WarningDot() }
                        if item.toggleable {
                            GradientToggle(isOn: Binding(
                                get: { item.toggleValue },
                                set: { newValue in onBiometricsToggle?(newValue) }
                            ))
                        }
                        RowChevron()
                    }
                }
            }
        }
    }

    /// Maps a `SecurityItemData.key` to the matching Figma Streamline Remix
    /// shape at 22pt — sized to read like the 24pt Figma glyph inside the
    /// 44pt liquid-glass circle.
    @ViewBuilder
    private func iconShape(for key: String) -> some View {
        switch key {
        case "passkey":
            AdminFillIconShape().fill(Color.white).frame(width: 22, height: 22)
        case "email":
            MailFillIconShape().fill(Color.white).frame(width: 22, height: 22)
        case "biometrics":
            FingerprintFillIconShape().fill(Color.white).frame(width: 22, height: 22)
        case "secret-key":
            UploadCloudFillIconShape().fill(Color.white).frame(width: 22, height: 22)
        case "signing-key":
            Key2FillIconShape().fill(Color.white).frame(width: 22, height: 22)
        default:
            Image(systemName: "questionmark.circle.fill")
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)
        }
    }

    @ViewBuilder
    private var recoveryStatusFooter: some View {
        if !viewModel.recoveryStatus.isEmpty {
            let isFailed = viewModel.recoveryStatus.lowercased().contains("failed")
            let isComplete = viewModel.recoveryStatus.lowercased().contains("complete")
            Text(viewModel.recoveryStatus)
                .font(.appBodySmall)
                .foregroundColor(
                    isFailed ? Color(hex: "#FF6B6B")
                    : isComplete ? Color(hex: "#3DDC84")
                    : .white.opacity(0.7)
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 8)
                .accessibilityLabel(viewModel.recoveryStatus)
        }
    }

}

// MARK: - Preview

#Preview("Medium, attention needed") {
    let vm = SecurityPrivacyViewModel()
    vm.visible = true
    vm.level = .medium
    vm.authenticationItems = [
        SecurityItemData(key: "passkey", needsAttention: false, toggleable: false, toggleValue: false),
        SecurityItemData(key: "email", needsAttention: true, toggleable: false, toggleValue: false),
        SecurityItemData(key: "biometrics", needsAttention: false, toggleable: true, toggleValue: true)
    ]
    vm.backupItems = [
        SecurityItemData(key: "secret-key", needsAttention: false, toggleable: false, toggleValue: false),
        SecurityItemData(key: "signing-key", needsAttention: true, toggleable: false, toggleValue: false)
    ]
    vm.recoveryStatus = "Recovery in progress..."
    return SecurityPrivacyContentView(
        viewModel: vm,
        onBack: { print("back") },
        onItemTap: { key in print("tap_\(key)") },
        onBiometricsToggle: { v in print("biometrics_\(v)") },
        onBackupAccountTap: { print("backup_account") }
    )
}
