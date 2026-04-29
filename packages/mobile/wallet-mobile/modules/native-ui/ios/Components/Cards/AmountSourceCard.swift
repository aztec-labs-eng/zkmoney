import SwiftUI

/// Amount-entry source card. Top row is "From:" + balance, bottom row is the
/// sender avatar + name/handle + an amount slot. The amount slot is a
/// `@ViewBuilder` so callers plug in either a `Text` (read-only) or a
/// `TextField` (editable) without forking the layout.
struct AmountSourceCard<Amount: View>: View {
    let senderName: String
    let senderHandle: String
    let senderAvatarColors: [Color]
    let balance: Double
    @ViewBuilder let amount: () -> Amount

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("From:")
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.secondaryText)
                    .tracking(-0.132)
                Spacer(minLength: 0)
                HStack(spacing: 2) {
                    Text("Balance:")
                        .tracking(-0.132)
                    Text(formatBalance(balance))
                        .tracking(-0.132)
                }
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)
            }

            HStack(spacing: 8) {
                AmountSourceAvatar(name: senderName, colors: senderAvatarColors, size: 40)

                VStack(alignment: .leading, spacing: 0) {
                    Text(senderName)
                        .font(.appCardTitle)
                        .tracking(0.3)
                        .foregroundColor(AppTheme.primaryText)
                    Text(senderHandle)
                        .font(.appCaptionMedium)
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer(minLength: 0)

                amount()
                    .font(.appDisplay)
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
        }
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.1))
        )
        .shadow(color: .black.opacity(0.05), radius: 22.4, x: 0, y: 0)
    }

    private func formatBalance(_ value: Double) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.maximumFractionDigits = value.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        return formatter.string(from: NSNumber(value: value)) ?? "$0"
    }
}

struct TransferAmountPerson {
    let name: String
    let handle: String
    var imageUrl: String? = nil
    var avatarColors: [Color] = [AppTheme.purpleAccent, AppTheme.cyanAccent]
}

/// Stacked From/To amount card used by onchain transfer-style amount entry.
/// It mirrors the send/request card proportions while allowing wallet image
/// avatars and plain role labels from Figma.
struct TransferAmountCard<Amount: View>: View {
    enum CornerStyle {
        case roundedTop
        case roundedBottom
        case allRounded
    }

    let roleLabel: String
    let person: TransferAmountPerson
    var balanceText: String?
    var balanceLoading: Bool = false
    var showsBalanceTokenIcon: Bool = false
    var amountColor: Color = AppTheme.primaryText
    var amountCaption: String? = nil
    var cornerStyle: CornerStyle = .allRounded
    @ViewBuilder let amount: () -> Amount

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            headerRow

            HStack(spacing: 8) {
                avatar

                VStack(alignment: .leading, spacing: 0) {
                    Text(person.name)
                        .font(.appCardTitle)
                        .tracking(0.3)
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)

                    Text(person.handle)
                        .font(.appCaptionMedium)
                        .foregroundColor(AppTheme.secondaryText)
                        .lineLimit(1)
                }

                Spacer(minLength: 0)

                VStack(alignment: .trailing, spacing: 0) {
                    amount()
                        .font(.system(size: 32, weight: .semibold))
                        .foregroundColor(amountColor)
                        .lineLimit(1)
                        .minimumScaleFactor(0.55)

                    if let amountCaption {
                        Text(amountCaption)
                            .font(.system(size: 11, weight: .regular))
                            .tracking(-0.121)
                            .foregroundColor(amountColor)
                            .lineLimit(1)
                    }
                }
            }
            .frame(height: 40)
        }
        .padding(16)
        .background(backgroundShape)
        .shadow(color: .black.opacity(0.05), radius: 22.4, x: 0, y: 0)
    }

    private var headerRow: some View {
        HStack {
            Text(roleLabel)
                .font(.appCaptionMedium)
                .tracking(-0.132)
                .foregroundColor(AppTheme.secondaryText)

            Spacer(minLength: 0)

            HStack(spacing: 2) {
                Text("Balance:")
                    .tracking(-0.132)

                if balanceLoading {
                    ProgressView()
                        .tint(AppTheme.secondaryText)
                        .scaleEffect(0.55)
                } else {
                    Text(balanceText ?? "$0")
                        .tracking(-0.132)
                }

                if showsBalanceTokenIcon {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 9.6, height: 9.6)
                        .clipShape(Circle())
                }
            }
            .font(.appCaptionMedium)
            .foregroundColor(AppTheme.secondaryText)
        }
    }

    @ViewBuilder
    private var avatar: some View {
        if let url = person.imageUrl, let imageURL = URL(string: url) {
            AsyncImage(url: imageURL) { phase in
                switch phase {
                case .success(let image):
                    image
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                default:
                    fallbackAvatar
                }
            }
            .frame(width: 40, height: 40)
            .clipShape(Circle())
        } else {
            fallbackAvatar
        }
    }

    private var fallbackAvatar: some View {
        GradientInitialAvatar(
            name: person.name,
            colors: person.avatarColors,
            size: 40
        )
    }

    @ViewBuilder
    private var backgroundShape: some View {
        if #available(iOS 16.0, *) {
            UnevenRoundedRectangle(cornerRadii: cornerRadii16, style: .continuous)
                .fill(Color.white.opacity(0.1))
        } else {
            RoundedRectangle(cornerRadius: cornerStyle == .allRounded ? 12 : 8, style: .continuous)
                .fill(Color.white.opacity(0.1))
        }
    }

    @available(iOS 16.0, *)
    private var cornerRadii16: RectangleCornerRadii {
        switch cornerStyle {
        case .roundedTop:
            return RectangleCornerRadii(
                topLeading: 12,
                bottomLeading: 4,
                bottomTrailing: 4,
                topTrailing: 12
            )
        case .roundedBottom:
            return RectangleCornerRadii(
                topLeading: 4,
                bottomLeading: 12,
                bottomTrailing: 12,
                topTrailing: 4
            )
        case .allRounded:
            return RectangleCornerRadii(
                topLeading: 12,
                bottomLeading: 12,
                bottomTrailing: 12,
                topTrailing: 12
            )
        }
    }
}

private struct AmountSourceAvatar: View {
    let name: String
    let colors: [Color]
    let size: CGFloat

    private var initial: String {
        String(name.first.map(String.init) ?? "?").uppercased()
    }

    var body: some View {
        ZStack {
            Circle().fill(
                LinearGradient(
                    colors: colors,
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            )
            Text(initial)
                .font(.system(size: size * 0.42, weight: .semibold))
                .foregroundColor(.white)
        }
        .frame(width: size, height: size)
    }
}

#Preview {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        AmountSourceCard(
            senderName: "Honk",
            senderHandle: "@honktheg00se",
            senderAvatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
            balance: 200,
            amount: { Text("-$67.30") }
        )
        .padding(24)
    }
    .colorScheme(.dark)
}
