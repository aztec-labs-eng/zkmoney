import SwiftUI

/// Terminal-state pill rendered for a Cancel / Speed Up race.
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

    /// Replacement leg mined first. Cancel → "Payment cancelled" (green).
    /// Speedup → "Payment confirmed (sped up)" (green).
    case minedAsReplacement(kind: ActivityTxLegKind)

    /// Original mined first; replacement lost. Cancel → amber, "Payment went
    /// through. Cancellation didn't make it in time." with optional `viewTxLink`.
    /// Speedup → blue/grey, "Original mined first" (no harm; user paid the
    /// original fee).
    case minedAsOriginal(kind: ActivityTxLegKind, viewTxLink: URL?)

    /// R6 — original was already mined when proveCancel/proveSpeedUp ran;
    /// no replacement was submitted, no fee charged. Cancel → amber "Payment
    /// was already sent." Speedup → blue "Already confirmed".
    case alreadyMinedSkip(kind: ActivityTxLegKind)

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

        case .minedAsReplacement(let leg):
            pillRow(
                icon: "checkmark.seal.fill",
                tint: AppTheme.accentGreen,
                text: leg == .speedup ? "Payment confirmed (sped up)" : "Payment cancelled"
            )

        case .minedAsOriginal(let leg, let viewTxLink):
            switch leg {
            case .cancel, .send:
                pillRow(
                    icon: "exclamationmark.circle.fill",
                    tint: AppTheme.accentAmber,
                    text: "Payment went through. Cancellation didn't make it in time.",
                    trailing: { viewTxLinkButton(url: viewTxLink) }
                )
            case .speedup:
                // Parity with cancel-side copy clarity. The bare
                // "Original mined first" was correct but minimalist;
                // users couldn't tell whether their speed-up had been
                // a no-op or a bug. Spell out the outcome.
                //
                // No trailing viewTxLink here — the React DTO doesn't
                // currently set `viewTxLink` for speed-up rows
                // (activity.tsx:578-588 only sets it for cancel),
                // so wiring the trailing button would render an
                // inert affordance. Cancel side keeps the trailing
                // link.
                pillRow(
                    icon: "info.circle.fill",
                    tint: AppTheme.accentBlueGrey,
                    text: "Original confirmed first — speed-up didn't make it in time"
                )
            }

        case .alreadyMinedSkip(let leg):
            switch leg {
            case .cancel, .send:
                pillRow(
                    icon: "info.circle.fill",
                    tint: AppTheme.accentAmber,
                    text: "Payment was already sent."
                )
            case .speedup:
                pillRow(
                    icon: "info.circle.fill",
                    tint: AppTheme.accentBlueGrey,
                    text: "Already confirmed"
                )
            }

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
}
