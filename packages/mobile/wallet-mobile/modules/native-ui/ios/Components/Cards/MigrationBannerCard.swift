import SwiftUI

/// Which upgrade entry the Home banner shows. Raw values match the RN `migrationBanner` prop.
enum MigrationBannerVariant: String {
    case upgradeAvailable = "upgrade-available"
    case unknownRetry = "unknown-retry"
    case addressPending = "address-pending"

    /// SF fallback for the variants that don't use the badge art.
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
        case .upgradeAvailable: return "Same wallet, but quicker transactions. Tap to upgrade."
        case .unknownRetry: return "Tap to try again."
        case .addressPending: return "One quick confirmation left. Tap to continue."
        }
    }
}

/// Home-screen upgrade entry card. Indigo→violet gradient with the 3D upgrade
/// badge bleeding off the trailing edge (per Figma); the whole card is one tap target.
struct MigrationBannerCard: View {
    let variant: MigrationBannerVariant
    var onTap: (() -> Void)?

    var body: some View {
        Button(action: { onTap?() }) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(variant.title)
                        .font(.scaledSen(15, weight: .bold))
                        .foregroundColor(.white)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                    Text(variant.subtitle)
                        .font(.scaledSen(12))
                        .foregroundColor(.white.opacity(0.85))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .multilineTextAlignment(.leading)

                Spacer(minLength: 0)

                if variant == .upgradeAvailable {
                    Image("migration-badge", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 96, height: 96)
                        .offset(x: 12)
                } else {
                    Image(systemName: variant.icon)
                        .font(.system(size: 26, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(width: 44, height: 44)
                }
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity)
            .frame(height: 83)
            .background(
                LinearGradient(
                    colors: [Color(hex: "#4E4CFF"), Color(hex: "#D14AFB")],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            )
            .clipShape(RoundedRectangle(cornerRadius: 16))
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
