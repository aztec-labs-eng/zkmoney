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
            incomingBubble(status: status)
        case .outgoingSend(let status):
            outgoingSendBubble(status: status)
        case .outgoingRequest:
            outgoingRequestBubble()
        case .incomingRequest:
            incomingRequestBubble(onView: onTap ?? {})
        case .declinedRequest:
            declinedRequestBubble()
        case .withdrawal(let status):
            withdrawalBubble(status: status)
        case .deposit(let status):
            depositBubble(status: status)
        }
    }

    /// Wraps the visible bubble (VStack + background) in a `Button` when an
    /// `onTap` is provided, leaving the surrounding `HStack` (avatar, Spacer)
    /// outside the hit area so empty-row taps don't intercept downstream
    /// touch events (e.g. the Request/Send action bar below the scroll view).
    @ViewBuilder
    private func tappableBubble<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        if let onTap = onTap {
            Button(action: onTap) { content() }
                .buttonStyle(ScaleButtonStyle())
        } else {
            content()
        }
    }

    // MARK: - Incoming receive (left, white)

    private func incomingBubble(status: ContactChatMessage.Status) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            avatar(party: .contact)
            tappableBubble {
                VStack(alignment: .leading, spacing: 8) {
                    pill(label: "Received", direction: .left, color: transferPillColor(status))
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
            }
            Spacer(minLength: 0)
        }
    }

    // MARK: - Outgoing send (right, gradient)

    private func outgoingSendBubble(status: ContactChatMessage.Status) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            Spacer(minLength: 0)
            tappableBubble {
                VStack(alignment: .trailing, spacing: 8) {
                    pill(label: "Sent", direction: .right, color: transferPillColor(status))
                    Text(message.amount)
                        .font(.appTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                    // Figma 12: the in-flight sent bubble reads "Sending..." with
                    // a light spinner on the bright gradient (not a timestamp).
                    footer(
                        status: status,
                        alignment: .trailing,
                        pendingLabel: "Sending...",
                        pendingTint: .white
                    )
                }
                .padding(12)
                .background(
                    outgoingTransferBackground(status: status)
                )
            }
            avatar(party: .currentUser)
        }
    }

    // MARK: - Outgoing request (right, purple→cyan gradient — frame 7458-3532)

    /// Tappable (opens the request detail sheet). Per the revised Figma the
    /// outgoing request bubble matches the Send-bubble treatment — a purple→cyan
    /// gradient with a white "Requested" pill — and no longer carries an inline
    /// Cancel button (cancel moved to the detail sheet).
    private func outgoingRequestBubble() -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            Spacer(minLength: 0)
            tappableBubble {
                VStack(alignment: .trailing, spacing: 8) {
                    pill(label: "Requested", direction: .right, color: .white)
                    Text(message.amount)
                        .font(.appTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                    Text(message.timeLabel)
                        .font(.appMicro)
                        .tracking(-0.121)
                        .foregroundColor(AppTheme.secondaryText)
                        .padding(.horizontal, 4)
                }
                .padding(12)
                .background(
                    bubbleBackground(
                        corners: .outgoingShape,
                        fill: AppTheme.purpleCyanGradient
                    )
                )
            }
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
                        .padding(.horizontal, 32)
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
            Spacer(minLength: 0)
        }
    }

    // MARK: - Declined request (left, strikethrough — frame 7579-5613)

    /// Tappable (opens the declined request detail sheet, frame 7579-5675).
    private func declinedRequestBubble() -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            avatar(party: .contact)
            tappableBubble {
                VStack(alignment: .leading, spacing: 8) {
                    LiquidGlassPill(
                        label: "Declined",
                        icon: "",
                        customIcon: AnyView(
                            Image(systemName: "xmark")
                                .font(.system(size: 8, weight: .bold))
                                .foregroundColor(AppTheme.accentPink)
                        ),
                        iconLeading: true,
                        foreground: AppTheme.accentPink,
                        fallbackFill: Color(hex: "#FDFDFD").opacity(0.03),
                        labelTracking: -0.11,
                        shadowRadius: 10.9
                    )
                    Text(message.amount)
                        .font(.appTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                        .strikethrough(true, color: AppTheme.primaryText)
                        .lineLimit(1)
                    Text(message.timeLabel)
                        .font(.appMicro)
                        .tracking(-0.121)
                        .foregroundColor(AppTheme.secondaryText)
                        .padding(.horizontal, 4)
                }
                .padding(12)
                .background(
                    bubbleBackground(
                        corners: .incomingShape,
                        fill: AppTheme.primaryText.opacity(0.1)
                    )
                )
            }
            Spacer(minLength: 0)
        }
    }

    // MARK: - Onchain withdrawal (right, gradient — half opacity when pending)

    private func withdrawalBubble(status: ContactChatMessage.Status) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            Spacer(minLength: 0)
            tappableBubble {
                VStack(alignment: .trailing, spacing: 8) {
                    onchainPill(label: "Withdrawal", kind: .withdrawal, color: transferPillColor(status))
                    Text(message.amount)
                        .font(.appTitleMedium)
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                    footer(status: status, alignment: .trailing)
                }
                .padding(12)
                .background(
                    withdrawalBackground(status: status)
                )
            }
            avatar(party: .currentUser)
        }
    }

    // MARK: - Onchain deposit (left, white-10%)

    private func depositBubble(status: ContactChatMessage.Status) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            avatar(party: .contact)
            tappableBubble {
                VStack(alignment: .leading, spacing: 8) {
                    onchainPill(label: "Deposit", kind: .deposit, color: transferPillColor(status))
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
            }
            Spacer(minLength: 0)
        }
    }

    /// Pending withdrawals use the half-opacity Figma gradient (the same
    /// 88° purple→cyan but with each stop at 50% alpha) so the bubble reads
    /// as "in flight". Other states match the existing outgoing treatment.
    @ViewBuilder
    private func withdrawalBackground(status: ContactChatMessage.Status) -> some View {
        switch status {
        case .pending:
            bubbleBackground(
                corners: .outgoingShape,
                fill: LinearGradient(
                    colors: [
                        Color(hex: "#A000FF").opacity(0.5),
                        Color(hex: "#0099FF").opacity(0.5),
                    ],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            )
        default:
            outgoingTransferBackground(status: status)
        }
    }

    private enum OnchainPillKind { case withdrawal, deposit }

    /// Onchain pill — same chrome as the P2P transfer pill but with the
    /// Streamline `Upload-2-Fill` / `Download-2-Fill` glyph instead of
    /// `Share-Forward-Fill`.
    private func onchainPill(label: String, kind: OnchainPillKind, color: Color) -> some View {
        let icon: AnyView
        switch kind {
        case .withdrawal:
            icon = AnyView(
                WithdrawTrayIconShape()
                    .fill(color)
                    .frame(width: 12, height: 12)
            )
        case .deposit:
            icon = AnyView(
                DepositTrayIconShape()
                    .fill(color)
                    .frame(width: 12, height: 12)
            )
        }
        return LiquidGlassPill(
            label: label,
            icon: "",
            customIcon: icon,
            foreground: color,
            tint: nil,
            tintOpacity: 0,
            fallbackFill: Color(hex: "#FDFDFD").opacity(0.03),
            labelTracking: -0.11,
            shadowRadius: 10.9
        )
    }

    // MARK: - Pill

    private enum PillDirection { case left, right }

    private func pill(label: String, direction: PillDirection, color: Color) -> some View {
        let isGold = color != .white
        // Streamline `Share-Forward-Fill` at 12pt, mirrored horizontally for
        // the left-facing "You receive" variant. Matches the Figma pill across
        // all bubble states.
        let arrow = AnyView(
            ShareForwardFillIconShape()
                .fill(color)
                .frame(width: 12, height: 12)
                .scaleEffect(x: direction == .right ? 1 : -1, y: 1)
        )
        return LiquidGlassPill(
            label: label,
            icon: "",
            customIcon: arrow,
            foreground: color,
            // Figma pill background is a dim ~3% tint of its accent color —
            // no additional gold tint overlay.
            tint: nil,
            tintOpacity: 0,
            fallbackFill: isGold
                ? color.opacity(0.03)
                : Color(hex: "#FDFDFD").opacity(0.03),
            labelTracking: -0.11,
            shadowRadius: 10.9
        )
    }

    // MARK: - Footer (time + status)

    @ViewBuilder
    private func footer(
        status: ContactChatMessage.Status,
        alignment: HorizontalAlignment,
        pendingLabel: String? = nil,
        pendingTint: Color? = nil
    ) -> some View {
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
                // `pendingLabel`/`pendingTint` let the outgoing-send bubble show
                // "Sending..." in white on its gradient (Figma 12); other
                // callers fall back to the timestamp in muted secondaryText.
                Text(pendingLabel ?? message.timeLabel)
                    .font(.appMicro)
                    .tracking(-0.121)
                    .foregroundColor(pendingTint ?? AppTheme.secondaryText)
                RotatingSpinnerIcon(color: pendingTint ?? AppTheme.secondaryText)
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
    id: "cyphergirl",
    name: "cyphergirl",
    tag: "@cyphergirl.zk.money",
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
                        id: "3b",
                        dateLabel: "03 February",
                        timeLabel: "Pending",
                        amount: "-$23.00",
                        role: .outgoingSend(status: .pending)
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
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "7",
                        dateLabel: "03 February",
                        timeLabel: "16:42",
                        amount: "-$37.25",
                        role: .withdrawal(status: .confirmed)
                    ),
                    contact: previewChatContact
                )
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "8",
                        dateLabel: "03 February",
                        timeLabel: "Pending",
                        amount: "-$15.00",
                        role: .withdrawal(status: .pending)
                    ),
                    contact: previewChatContact
                )
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "9",
                        dateLabel: "15 February",
                        timeLabel: "11:15",
                        amount: "$25.23",
                        role: .deposit(status: .confirmed)
                    ),
                    contact: previewChatContact
                )
                ContactChatBubble(
                    message: ContactChatMessage(
                        id: "10",
                        dateLabel: "15 February",
                        timeLabel: "Pending",
                        amount: "$200.00",
                        role: .deposit(status: .pending)
                    ),
                    contact: previewChatContact
                )
            }
            .padding(16)
        }
    }
}
