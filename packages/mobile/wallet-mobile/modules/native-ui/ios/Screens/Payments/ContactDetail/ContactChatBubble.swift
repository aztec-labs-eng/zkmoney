import SwiftUI

/// One chat bubble in `ContactChatHistoryView`. Layout swings between
/// left-aligned (incoming) and right-aligned (outgoing) and the four role
/// styles each render with their own pill, background, and footer. Falls back
/// to symmetric `RoundedRectangle` on iOS 15 where `UnevenRoundedRectangle`
/// is unavailable.
struct ContactChatBubble: View {
    let message: ContactChatMessage
    let contact: PaymentContact
    var currentUserName: String = "You"
    var currentUserAvatarColors: [Color] = [AppTheme.purpleAccent, AppTheme.cyanAccent]
    var onTap: (() -> Void)? = nil

    var body: some View {
        switch message.role {
        case .incomingReceive(let status):
            wrapTappable(incomingBubble(status: status))
        case .outgoingSend(let status):
            wrapTappable(outgoingSendBubble(status: status))
        case .outgoingRequest:
            wrapTappable(outgoingRequestBubble(onCancel: onTap ?? {}))
        case .incomingRequest:
            wrapTappable(incomingRequestBubble(onView: onTap ?? {}))
        }
    }

    @ViewBuilder
    private func wrapTappable<V: View>(_ bubble: V) -> some View {
        if let onTap = onTap {
            Button(action: onTap) { bubble }
                .buttonStyle(ScaleButtonStyle())
        } else {
            bubble
        }
    }

    // MARK: - Incoming receive (left, white)

    private func incomingBubble(status: ContactChatMessage.Status) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            avatar(party: .contact)
            VStack(alignment: .leading, spacing: 8) {
                pill(label: "You receive", direction: .left, color: transferPillColor(status))
                Text(message.amount)
                    .font(.appTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                footer(status: status, alignment: .leading)
            }
            .padding(12)
            .background(
                incomingTransferBackground(status: status)
            )
            .frame(minWidth: 150, maxWidth: 240, alignment: .leading)
            Spacer(minLength: 0)
        }
    }

    // MARK: - Outgoing send (right, gradient)

    private func outgoingSendBubble(status: ContactChatMessage.Status) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 8) {
                pill(label: "You sent", direction: .right, color: transferPillColor(status))
                Text(message.amount)
                    .font(.appTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                footer(status: status, alignment: .trailing)
            }
            .padding(12)
            .background(
                outgoingTransferBackground(status: status)
            )
            .frame(minWidth: 150, maxWidth: 240, alignment: .trailing)
            avatar(party: .currentUser)
        }
    }

    // MARK: - Outgoing request (right, golden)

    private func outgoingRequestBubble(onCancel: @escaping () -> Void) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 8) {
                pill(label: "You requested", direction: .right, color: AppTheme.accentGold)
                Text(message.amount)
                    .font(.appTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                Text(message.timeLabel)
                    .font(.appMicro)
                    .tracking(-0.121)
                    .foregroundColor(AppTheme.secondaryText)
                    .padding(.horizontal, 4)

                Button(action: onCancel) {
                    Text("Cancel request")
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(
                            Capsule().fill(AppTheme.primaryText.opacity(0.05))
                        )
                }
                .buttonStyle(ScaleButtonStyle())
            }
            .padding(12)
            .background(
                bubbleBackground(
                    corners: .outgoingShape,
                    fill: AppTheme.accentGold.opacity(0.1)
                )
            )
            .frame(minWidth: 180, maxWidth: 260, alignment: .trailing)
            avatar(party: .currentUser)
        }
    }

    // MARK: - Incoming request (left, golden)

    private func incomingRequestBubble(onView: @escaping () -> Void) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            avatar(party: .contact)
            VStack(alignment: .leading, spacing: 8) {
                pill(label: "Is requesting", direction: .right, color: AppTheme.accentGold)
                Text(message.amount)
                    .font(.appTitleMedium)
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(1)
                Text(message.timeLabel)
                    .font(.appMicro)
                    .tracking(-0.121)
                    .foregroundColor(AppTheme.secondaryText)
                    .padding(.horizontal, 4)

                Button(action: onView) {
                    Text("View request")
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(
                            Capsule().fill(
                                AppTheme.purpleCyanGradient
                            )
                        )
                }
                .buttonStyle(ScaleButtonStyle())
            }
            .padding(12)
            .background(
                bubbleBackground(
                    corners: .incomingShape,
                    fill: AppTheme.accentGold.opacity(0.1)
                )
            )
            .frame(minWidth: 180, maxWidth: 260, alignment: .leading)
            Spacer(minLength: 0)
        }
    }

    // MARK: - Pill

    private enum PillDirection { case left, right }

    private func pill(label: String, direction: PillDirection, color: Color) -> some View {
        let isGold = color != .white
        return LiquidGlassPill(
            label: label,
            icon: direction == .right ? "arrowshape.right.fill" : "arrowshape.left.fill",
            foreground: color,
            tint: isGold ? color : nil,
            tintOpacity: isGold ? 0.18 : 0,
            fallbackFill: isGold ? color.opacity(0.08) : Color.white.opacity(0.03),
            labelTracking: -0.11,
            shadowRadius: 10.9
        )
    }

    // MARK: - Footer (time + status)

    @ViewBuilder
    private func footer(status: ContactChatMessage.Status, alignment: HorizontalAlignment) -> some View {
        HStack(spacing: 8) {
            switch status {
            case .confirmed:
                Text(message.timeLabel)
                    .font(.appMicro)
                    .tracking(-0.121)
                    .foregroundColor(AppTheme.secondaryText)
                DoubleCheckIcon()
                    .frame(width: 14, height: 10)
            case .pending:
                Text(message.timeLabel)
                    .font(.appMicro)
                    .tracking(-0.121)
                    .foregroundColor(AppTheme.secondaryText)
                RotatingSpinnerIcon()
                    .frame(width: 11, height: 11)
            case .failed:
                Text("Failed")
                    .font(.appMicro)
                    .tracking(-0.121)
                    .foregroundColor(AppTheme.accentPink)
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(AppTheme.accentPink)
            case .cancelled:
                Text("Cancelled")
                    .font(.appMicro)
                    .tracking(-0.121)
                    .foregroundColor(AppTheme.secondaryText)
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(AppTheme.secondaryText)
            }
        }
        .padding(.horizontal, 4)
        .frame(
            maxWidth: .infinity,
            alignment: alignment == .leading ? .leading : .trailing
        )
    }

    // MARK: - Avatars

    private enum Party { case contact, currentUser }

    private func avatar(party: Party) -> some View {
        switch party {
        case .contact:
            return GradientInitialAvatar(
                name: contact.name,
                colors: contact.avatarColors,
                size: 40
            )
        case .currentUser:
            return GradientInitialAvatar(
                name: currentUserName,
                colors: currentUserAvatarColors,
                size: 40,
                ringed: true
            )
        }
    }

    // MARK: - Bubble background
    // `@ViewBuilder` produces View, not Shape, so we can't return `some Shape`
    // when the branches differ. Instead, return the already-filled background
    // View — UnevenRoundedRectangle on iOS 16+, RoundedRectangle on iOS 15.

    private enum BubbleCornerStyle {
        case incomingShape
        case outgoingShape
    }

    private func transferPillColor(_ status: ContactChatMessage.Status) -> Color {
        switch status {
        case .failed:    return AppTheme.accentPink
        case .cancelled: return AppTheme.secondaryText
        case .confirmed, .pending: return .white
        }
    }

    @ViewBuilder
    private func incomingTransferBackground(status: ContactChatMessage.Status) -> some View {
        switch status {
        case .failed:
            bubbleBackground(
                corners: .incomingShape,
                fill: AppTheme.accentPink.opacity(0.12)
            )
        case .cancelled:
            bubbleBackground(
                corners: .incomingShape,
                fill: AppTheme.primaryText.opacity(0.06)
            )
        case .confirmed, .pending:
            bubbleBackground(
                corners: .incomingShape,
                fill: AppTheme.primaryText.opacity(0.1)
            )
        }
    }

    @ViewBuilder
    private func outgoingTransferBackground(status: ContactChatMessage.Status) -> some View {
        switch status {
        case .failed:
            bubbleBackground(
                corners: .outgoingShape,
                fill: AppTheme.accentPink.opacity(0.12)
            )
        case .cancelled:
            bubbleBackground(
                corners: .outgoingShape,
                fill: AppTheme.primaryText.opacity(0.06)
            )
        case .confirmed, .pending:
            bubbleBackground(
                corners: .outgoingShape,
                fill: AppTheme.purpleCyanGradient
            )
        }
    }

    @ViewBuilder
    private func bubbleBackground<S: ShapeStyle>(
        corners: BubbleCornerStyle,
        fill: S
    ) -> some View {
        if #available(iOS 16.0, *) {
            UnevenRoundedRectangle(
                cornerRadii: corners == .incomingShape
                    ? .init(topLeading: 12, bottomLeading: 0, bottomTrailing: 12, topTrailing: 12)
                    : .init(topLeading: 12, bottomLeading: 12, bottomTrailing: 0, topTrailing: 12),
                style: .continuous
            )
            .fill(fill)
        } else {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(fill)
        }
    }
}

// MARK: - Preview

private let previewChatContact = PaymentContact(
    id: "alice",
    name: "Alice Anderson",
    tag: "@alice",
    address: nil,
    addressKind: "aztec-l2",
    provenance: nil,
    avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
)

#Preview("All bubble states") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ScrollView {
            VStack(spacing: 16) {
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "1",
                        dateLabel: "03 February",
                        timeLabel: "11:15",
                        amount: "+$25.23",
                        role: .incomingReceive(status: .confirmed)
                    ),
                    contact: previewChatContact
                )
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "2",
                        dateLabel: "03 February",
                        timeLabel: "Pending",
                        amount: "+$10.00",
                        role: .incomingReceive(status: .pending)
                    ),
                    contact: previewChatContact
                )
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "3",
                        dateLabel: "03 February",
                        timeLabel: "11:18",
                        amount: "-$23.57",
                        role: .outgoingSend(status: .confirmed)
                    ),
                    contact: previewChatContact
                )
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "4",
                        dateLabel: "03 February",
                        timeLabel: "11:20",
                        amount: "-$5.00",
                        role: .outgoingSend(status: .failed)
                    ),
                    contact: previewChatContact
                )
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "5",
                        dateLabel: "03 February",
                        timeLabel: "11:25",
                        amount: "$50.00",
                        role: .outgoingRequest
                    ),
                    contact: previewChatContact,
                    onTap: { print("cancel_request") }
                )
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "6",
                        dateLabel: "03 February",
                        timeLabel: "11:30",
                        amount: "$75.00",
                        role: .incomingRequest
                    ),
                    contact: previewChatContact,
                    onTap: { print("view_request") }
                )
            }
            .padding(16)
        }
    }
}
