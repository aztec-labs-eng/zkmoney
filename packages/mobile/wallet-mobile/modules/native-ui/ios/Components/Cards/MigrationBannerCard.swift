import SwiftUI

/// Which upgrade entry the Home banner shows. Raw values match the RN `migrationBanner` prop.
enum MigrationBannerVariant: String {
    case upgradeAvailable = "upgrade-available"
    case unknownRetry = "unknown-retry"
    case addressPending = "address-pending"

    var icon: String {
        switch self {
        case .upgradeAvailable: return "bolt.fill"
        case .unknownRetry: return "arrow.clockwise"
        case .addressPending: return "signature"
        }
    }

    var title: String {
        switch self {
        case .upgradeAvailable: return "Faster zk.money available"
        case .unknownRetry: return "Couldn't check for upgrades"
        case .addressPending: return "Finish updating your address"
        }
    }

    var subtitle: String {
        switch self {
        case .upgradeAvailable: return "Upgrade your account to the faster zk.money. Tap to get started."
        case .unknownRetry: return "Tap to try again."
        case .addressPending: return "One quick confirmation left. Tap to continue."
        }
    }
}

/// Home-screen upgrade entry card. Gradient banner styled after `OnchainPrivacyBanner`;
/// the whole card is one tap target.
struct MigrationBannerCard: View {
    let variant: MigrationBannerVariant
    var onTap: (() -> Void)?

    var body: some View {
        Button(action: { onTap?() }) {
            HStack(spacing: 16) {
                Image(systemName: variant.icon)
                    .font(.system(size: 26, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
                    .frame(width: 44, height: 44)

                VStack(alignment: .leading, spacing: 4) {
                    Text(variant.title)
                        .font(.scaledSen(16, weight: .bold))
                        .foregroundColor(AppTheme.primaryText)
                    Text(variant.subtitle)
                        .font(.scaledSen(12))
                        .foregroundColor(AppTheme.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .multilineTextAlignment(.leading)

                Spacer(minLength: 0)
            }
            .padding(20)
            .background(
                LinearGradient(
                    colors: [
                        AppTheme.cardGradientStart.opacity(0.82),
                        AppTheme.cardGradientEnd.opacity(0.82),
                    ],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            )
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(AppTheme.cardGradientStart, lineWidth: 1)
            )
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier("home-migration-banner-\(variant.rawValue)")
    }
}

// MARK: - Previews

#Preview("Upgrade available") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        MigrationBannerCard(variant: .upgradeAvailable, onTap: { print("tap") })
            .padding(24)
    }
}

#Preview("Unknown retry") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        MigrationBannerCard(variant: .unknownRetry, onTap: { print("tap") })
            .padding(24)
    }
}

#Preview("Address pending") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        MigrationBannerCard(variant: .addressPending, onTap: { print("tap") })
            .padding(24)
    }
}
