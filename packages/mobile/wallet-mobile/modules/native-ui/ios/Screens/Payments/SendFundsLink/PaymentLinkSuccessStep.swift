import SwiftUI

/// Successfully-created paylink details delivered from TS via the bridge.
/// Populated when proving completes; consumed by `PaymentLinkSuccessStep`.
struct PaylinkSuccessDetail: Equatable {
    let claimURL: String        // the claim link, e.g. "claim.zk.money/TqJhPA29zWKU5"
    let claimURLSuffix: String  // optional "(...)"; empty if not used
    let claimMethod: String     // "Open link" | "X handle" | "Email address"
    let claimableBy: String     // bound email when protected; empty when unprotected
    let amountFormatted: String // face amount of the link, e.g. "$25.00"
    let note: String            // optional note; empty hides the Note row
    let counterparty: String    // user's own handle (sender)
    let createdOn: String       // already formatted by TS
    let expiryDuration: String  // short duration for the details row, e.g. "7 days"
    let expirationStatus: String // long form, e.g. "Expires in 7 days" (kept for compat)
}

/// "Share link to send payment" — result step for the redesigned escrow paylink
/// flow (Figma node 7585:11728). Visually mirrors the requester-side
/// `ReceiveMoneyLinkContentView` result (privacy banner → link + QR → details →
/// Share/Copy → Additional information) with send-adapted copy, plus the
/// escrow-only **Cancel payment link** (refund) affordance the Figma omits but
/// the flow needs. Rendered as the `step == "success"` case in
/// `SendFundsLinkContentView`; forwards taps to the bridge events
/// (`onCopyLink` / `onShareLink` / `onCancelPaylink` / `onDone`).
struct PaymentLinkSuccessStep: View {
    let detail: PaylinkSuccessDetail
    var onDone: () -> Void = {}
    var onHelp: () -> Void = {}
    var onCopyLink: () -> Void = {}
    var onShareLink: () -> Void = {}
    var onCancelReclaim: () -> Void = {}

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 40) {
                    VStack(spacing: 16) {
                        OnchainPrivacyBanner()
                        resultCard
                    }
                    additionalInfoSection
                    cancelLink
                }
                .padding(.horizontal, 24)
                .padding(.top, 104)
                .padding(.bottom, 32)
            }

            topBar
        }
        .colorScheme(.dark)
    }

    // MARK: - Top Bar

    private var topBar: some View {
        ScreenNavBar(
            title: "Send money via link",
            onLeading: { onDone() }
        ) {
            GlassCircleButton(action: onHelp, accessibilityLabel: "Help") {
                Image("icon-question-line", bundle: NativeUIBundle.bundle)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 24, height: 24)
                    .foregroundColor(.white)
            }
        }
        .padding(.horizontal, 16)
        .background(alignment: .top) {
            AuroraTopBarBackdrop(maskFadeStart: 0.5)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    // MARK: - Result card

    private var resultCard: some View {
        VStack(spacing: 24) {
            VStack(spacing: 4) {
                Text("Share link to send payment")
                    .font(.scaledSen(20, weight: .bold))
                    .tracking(-0.22)
                    .foregroundColor(AppTheme.primaryText)
                    .multilineTextAlignment(.center)

                Button(action: { onCopyLink() }) {
                    HStack(spacing: 4) {
                        ChainLinkIconShape()
                            .fill(AppTheme.primaryText)
                            .frame(width: 16, height: 16)
                        Text(detail.claimURL)
                            .font(.scaledSen(16, weight: .medium))
                            .tracking(-0.176)
                            .foregroundColor(AppTheme.primaryText)
                            .underline()
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Image("icon-file-copy-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 16, height: 16)
                            .foregroundColor(AppTheme.primaryText)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("paylink-copy-url")
            }

            // QR encodes the actionable zkmoney:// deeplink (see paylinkDeeplink);
            // the link text above the code keeps the clean claim.zk.money form.
            QRCodeCard(payload: paylinkDeeplink(detail.claimURL), showLabel: false, invert: true, correctionLevel: "M")

            resultDetailsCard

            resultButtonsRow
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 32)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var resultDetailsCard: some View {
        VStack(spacing: 20) {
            detailRow(label: "Amount") {
                Text(detail.amountFormatted)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
            }
            if !detail.note.isEmpty {
                detailRow(label: "Note") {
                    Text(detail.note)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            detailRow(label: "Expiry duration") {
                Text(detail.expiryDuration)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
            }
            if !detail.claimableBy.isEmpty {
                detailRow(label: "Validation") {
                    Text(detail.claimableBy)
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
        }
        .padding(24)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
        )
    }

    private var resultButtonsRow: some View {
        HStack(spacing: 8) {
            Button(action: { onShareLink() }) {
                HStack(spacing: 4) {
                    Image("icon-share-forward-2-line", bundle: NativeUIBundle.bundle)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 24, height: 24)
                        .foregroundColor(.white)
                    Text("Share")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(Color.white.opacity(0.1))
                .clipShape(Capsule())
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
            }
            .buttonStyle(ScaleButtonStyle())

            CopyFeedbackButton(action: { onCopyLink() }) { copied in
                HStack(spacing: 4) {
                    if copied {
                        Image(systemName: "checkmark")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundColor(.white)
                    } else {
                        Image("icon-file-copy-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 24, height: 24)
                            .foregroundColor(.white)
                    }
                    Text(copied ? "Copied!" : "Copy link")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
            }
        }
    }

    // MARK: - Additional information

    private var additionalInfoSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Additional information")
                .font(.scaledSen(16, weight: .bold))
                .tracking(0.3)
                .foregroundStyle(AppTheme.titleTextGradient)

            VStack(spacing: 32) {
                infoPoint(
                    icon: "icon-shield-user-line",
                    title: "About the link",
                    body: "Anyone with the link can claim the payment. Routing is private — only that a payment to your @tag occurred is visible, not your balance or history."
                )
                infoPoint(
                    icon: "icon-calendar-close-line",
                    title: "Link expiry",
                    body: "After expiry, the link can no longer be claimed. You can reclaim your funds anytime."
                )
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(AppTheme.cardSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Cancel (refund) affordance

    private var cancelLink: some View {
        Button(action: { onCancelReclaim() }) {
            HStack {
                Text("Cancel payment link")
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.accentPink)
                Spacer()
                Image(systemName: "trash")
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.accentPink)
            }
            .padding(16)
            .background(AppTheme.pinkSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier("paylink-cancel-reclaim")
    }

    // MARK: - Shared helpers

    private func detailRow<Trailing: View>(
        label: String,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
            Spacer(minLength: 0)
            trailing()
        }
    }

    private func infoPoint(icon: String, title: String, body: String) -> some View {
        HStack(spacing: 12) {
            Image(icon, bundle: NativeUIBundle.bundle)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 24, height: 24)
                .foregroundColor(.white)
                .frame(width: 48, height: 48)
                .background(Color.white.opacity(0.1))
                .clipShape(Circle())

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
                Text(body)
                    .font(.scaledSen(12))
                    .foregroundColor(AppTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 0)
        }
    }
}

// MARK: - Preview

#Preview("Unprotected") {
    PaymentLinkSuccessStep(
        detail: PaylinkSuccessDetail(
            claimURL: "claim.zk.money/TqJhPA29zWKU5",
            claimURLSuffix: "(...)",
            claimMethod: "Open link",
            claimableBy: "",
            amountFormatted: "$25.00",
            note: "Pizza dinner",
            counterparty: "@honktheg00se",
            createdOn: "25-02-2026 20:54:26",
            expiryDuration: "7 days",
            expirationStatus: "Expires in 7 days"
        ),
        onDone: { print("done") },
        onCopyLink: { print("copy_link") },
        onShareLink: { print("share_link") },
        onCancelReclaim: { print("cancel_reclaim") }
    )
}

#Preview("Protected (email)") {
    PaymentLinkSuccessStep(
        detail: PaylinkSuccessDetail(
            claimURL: "claim.zk.money/AbCdEfGhIjK12",
            claimURLSuffix: "(...)",
            claimMethod: "Email address",
            claimableBy: "maria@zkpassport.id",
            amountFormatted: "$100.00",
            note: "",
            counterparty: "@honktheg00se",
            createdOn: "25-02-2026 20:54:26",
            expiryDuration: "30 days",
            expirationStatus: "Expires in 30 days"
        ),
        onDone: { print("done") },
        onCopyLink: { print("copy_link") },
        onShareLink: { print("share_link") },
        onCancelReclaim: { print("cancel_reclaim") }
    )
}
