import SwiftUI

/// Terminal-state pill rendered for a Cancel race.
///
/// Two callsites:
///
/// 1. **Send screen (U9)** — `.cancelledLocal` is shown briefly when a
///    local-prove cancel succeeds, then auto-dismissed by the surrounding
///    overlay. Only `.cancelledLocal` makes sense here; the activity-row
///    cases live on the activity feed.
/// 2. **Activity-row detail sheet (U12)** — every other case. Each
///    `TxRaceTerminalState × TxKind` combination from `proving-progress`
///    has a dedicated render so a future terminal-state addition fails
///    the exhaustive switch at compile time.
///
/// Plan reference: `docs/plans/2026-04-29-004-feat-cancel-transaction-plan.md`
/// lines 1389-1403.
enum TxRaceTerminalKind: Equatable {
    /// U9: send-screen local-prove cancel success. Green check.
    case cancelledLocal

    // ─── U12: activity-row terminal states ──────────────────────────────────

    /// Cancel replacement leg mined first. Renders "Payment cancelled".
    /// U7/R6 (Codex round-3): `flow` carries the original-flow kind so the
    /// rendered copy reads "Payment cancelled" / "Withdrawal cancelled" /
    /// "Paylink cancelled" depending on the source flow.
    case minedAsReplacement(kind: ActivityTxLegKind, flow: ActivityTxFlowKind)

    /// Original mined first; cancel replacement lost. Amber, "Payment went
    /// through. Cancellation didn't make it in time." with optional `viewTxLink`.
    case minedAsOriginal(kind: ActivityTxLegKind, flow: ActivityTxFlowKind, viewTxLink: URL?)

    /// R6 — original was already mined when proveCancel ran; no replacement
    /// was submitted, no fee charged. Amber "Payment was already sent."
    case alreadyMinedSkip(kind: ActivityTxLegKind, flow: ActivityTxFlowKind)

    /// Both legs reached non-success terminal state. Top-level state
    /// (NOT a sub-case of `submit-error` — see Codex round-1 finding #13).
    /// Red "Something went wrong. Neither your payment nor the cancellation
    /// completed. No funds were moved." with a "View details" link.
    case bothFailed

    /// `submit-error` with a `TxRaceErrorReason`-specific subcopy. The reason
    /// is passed as a string to keep this view free of a `proving-progress`
    /// dep. Caller maps `TxRaceErrorReason` → string at the bridge boundary.
    /// `nil` reason renders the fallback copy.
    case submitError(reason: TxRaceErrorReasonString?)

    /// Polling timed out without resolving. Grey "Still pending — check
    /// Activity later".
    case stillPending
}

/// String mirror of `TxRaceErrorReason` from `proving-progress`. Decoded from
/// the wire prop so `TxRaceTerminalPill` doesn't need a TS-side dep.
enum TxRaceErrorReasonString: String, Equatable {
    case submitRejectedOther = "submit-rejected-other"
    case submitRejectedDuplicateNullifierUnknown = "submit-rejected-duplicate-nullifier-unknown"
    case originalTxExpired = "original-tx-expired"
}

struct TxRaceTerminalPill: View {
    let kind: TxRaceTerminalKind
    /// U12 callbacks. Optional — sheets without a "View tx" / "View details"
    /// / "Retry" affordance simply don't tap-handle the absent action.
    var onViewTx: (() -> Void)?
    var onViewDetails: (() -> Void)?
    var onRetry: (() -> Void)?
    /// True when the original tx is still pending; gates the Retry button on
    /// `submit-rejected-other` per plan line 1398.
    var originalStillPending: Bool

    init(
        kind: TxRaceTerminalKind,
        onViewTx: (() -> Void)? = nil,
        onViewDetails: (() -> Void)? = nil,
        onRetry: (() -> Void)? = nil,
        originalStillPending: Bool = false
    ) {
        self.kind = kind
        self.onViewTx = onViewTx
        self.onViewDetails = onViewDetails
        self.onRetry = onRetry
        self.originalStillPending = originalStillPending
    }

    public var body: some View {
        switch kind {
        case .cancelledLocal:
            pillRow(
                icon: "checkmark.circle.fill",
                tint: AppTheme.accentGreen,
                text: "Cancelling… your inputs are kept"
            )

        case .minedAsReplacement(_, let flow):
            // U7/R6 (Codex round-3): kind-aware copy.
            pillRow(
                icon: "checkmark.seal.fill",
                tint: AppTheme.accentGreen,
                text: TxRaceTerminalPill.cancelledTitle(for: flow)
            )

        case .minedAsOriginal(_, let flow, let viewTxLink):
            pillRow(
                icon: "exclamationmark.circle.fill",
                tint: AppTheme.accentAmber,
                text: TxRaceTerminalPill.minedAsOriginalText(for: flow),
                trailing: { viewTxLinkButton(url: viewTxLink) }
            )

        case .alreadyMinedSkip(_, let flow):
            pillRow(
                icon: "info.circle.fill",
                tint: AppTheme.accentAmber,
                text: TxRaceTerminalPill.alreadyMinedText(for: flow)
            )

        case .bothFailed:
            pillRow(
                icon: "exclamationmark.octagon.fill",
                tint: AppTheme.accentPink,
                text: "Something went wrong. Neither your payment nor the cancellation completed. No funds were moved.",
                trailing: { viewDetailsLinkButton() }
            )

        case .submitError(let reason):
            submitErrorRow(reason: reason)

        case .stillPending:
            pillRow(
                icon: "clock.fill",
                tint: AppTheme.secondaryText,
                text: "Still pending — check Activity later"
            )
        }
    }

    // MARK: - Row builders

    @ViewBuilder
    private func pillRow<Trailing: View>(
        icon: String,
        tint: Color,
        text: String,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: icon)
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(tint)
            VStack(alignment: .leading, spacing: 4) {
                Text(text)
                    .font(.appBody)
                    .foregroundColor(AppTheme.primaryText)
                trailing()
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(tint.opacity(0.15))
        )
    }

    private func pillRow(icon: String, tint: Color, text: String) -> some View {
        pillRow(icon: icon, tint: tint, text: text, trailing: { EmptyView() })
    }

    @ViewBuilder
    private func submitErrorRow(reason: TxRaceErrorReasonString?) -> some View {
        switch reason {
        case .submitRejectedOther:
            pillRow(
                icon: "exclamationmark.triangle.fill",
                tint: AppTheme.accentAmber,
                text: "Cancellation couldn't be submitted (network error). The payment may still go through.",
                trailing: {
                    if originalStillPending, let onRetry {
                        retryButton(action: onRetry)
                    } else {
                        EmptyView()
                    }
                }
            )
        case .submitRejectedDuplicateNullifierUnknown:
            pillRow(
                icon: "hourglass",
                tint: AppTheme.accentBlueGrey,
                text: "Cancellation conflicted with another tx. Checking outcome…"
            )
        case .originalTxExpired:
            pillRow(
                icon: "xmark.octagon.fill",
                tint: AppTheme.accentPink,
                text: "This payment expired before it could be processed. No funds moved."
            )
        case .none:
            pillRow(
                icon: "exclamationmark.triangle.fill",
                tint: AppTheme.accentPink,
                text: "Cancellation failed (network error)."
            )
        }
    }

    // MARK: - Trailing actions

    @ViewBuilder
    private func viewTxLinkButton(url: URL?) -> some View {
        if let url, let onViewTx {
            Button(action: onViewTx) {
                Text("View tx")
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.accentAmber)
                    .underline()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("tx-race-view-tx")
            .help(url.absoluteString)
        } else if onViewTx != nil {
            Button(action: { onViewTx?() }) {
                Text("View tx")
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.accentAmber)
                    .underline()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("tx-race-view-tx")
        } else {
            EmptyView()
        }
    }

    @ViewBuilder
    private func viewDetailsLinkButton() -> some View {
        if let onViewDetails {
            Button(action: onViewDetails) {
                Text("View details")
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.accentPink)
                    .underline()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("tx-race-view-details")
        } else {
            EmptyView()
        }
    }

    private func retryButton(action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text("Retry")
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.accentAmber)
                .underline()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("tx-race-retry")
    }

    // MARK: - U7/R6 (Codex round-3) kind-aware copy
    //
    // Static so callers can render identical copy outside this view (e.g.
    // for analytics labels or alerts) without instantiating the pill.

    static func cancelledTitle(for flow: ActivityTxFlowKind) -> String {
        switch flow {
        case .send: return "Payment cancelled"
        case .withdraw: return "Withdrawal cancelled"
        case .paylinkCreate: return "Paylink cancelled"
        }
    }

    static func minedAsOriginalText(for flow: ActivityTxFlowKind) -> String {
        switch flow {
        case .send:
            return "Payment went through. Cancellation didn't make it in time."
        case .withdraw:
            return "Withdrawal went through. Cancellation didn't make it in time."
        case .paylinkCreate:
            return "Paylink was created. Cancellation didn't make it in time."
        }
    }

    static func alreadyMinedText(for flow: ActivityTxFlowKind) -> String {
        switch flow {
        case .send: return "Payment was already sent."
        case .withdraw: return "Withdrawal was already submitted."
        case .paylinkCreate: return "Paylink was already created."
        }
    }
}
