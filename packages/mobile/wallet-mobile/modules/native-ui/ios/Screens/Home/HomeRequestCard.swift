import SwiftUI

struct HomeRequestCardModel: Equatable {
    let id: String
    let tag: String
    let timestamp: Date
    let amount: String
    let avatarColors: [Color]

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id && lhs.amount == rhs.amount }
}

/// Home hero card for the newest pending incoming payment request
/// (Figma 7645-4203). Decline is immediate; Send opens the request sheet.
struct HomeRequestCard: View {
    let model: HomeRequestCardModel
    var onDecline: () -> Void
    var onSend: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            HStack(spacing: 8) {
                GradientInitialAvatar(name: model.tag, colors: model.avatarColors, size: 44)
                    .frame(width: 44, height: 44)

                VStack(alignment: .leading, spacing: 4) {
                    Text("@\(model.tag)")
                        .font(.appCardTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                    Text(TimestampDisplay.rowLabel(for: model.timestamp))
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                }

                Spacer(minLength: 12)

                VStack(alignment: .trailing, spacing: 4) {
                    Text(model.amount)
                        .font(.appCardTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                    StatusBadgeView(label: "You owe", style: .request)
                }
            }

            HStack(spacing: 12) {
                actionButton("Decline", gradient: false, action: onDecline)
                actionButton("Send", gradient: true, action: onSend)
            }
        }
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 16)
                .fill(Color.white.opacity(0.05))
                .overlay(
                    RoundedRectangle(cornerRadius: 16)
                        .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1.5)
                )
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Payment request from @\(model.tag) for \(model.amount)")
    }

    private func actionButton(_ title: String, gradient: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.appBodySemibold)
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 38)
                .background(
                    Group {
                        if gradient {
                            Capsule().fill(AppTheme.purpleCyanGradient)
                        } else {
                            Capsule()
                                .fill(Color.white.opacity(0.1))
                                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                        }
                    }
                )
        }
        .buttonStyle(ScaleButtonStyle())
    }
}

#Preview("Home request card") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeRequestCard(
            model: HomeRequestCardModel(
                id: "req-1",
                tag: "cyphergirl",
                timestamp: Date(),
                amount: "-$50.25",
                avatarColors: [Color(hex: "#7C5CFF"), Color(hex: "#37B6FF")]
            ),
            onDecline: { print("decline") },
            onSend: { print("send") }
        )
        .padding(24)
    }
}
