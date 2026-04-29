import SwiftUI

/// Direction of a transaction in the wallet history view.
enum TransactionDirection {
    case deposit
    case withdrawal
}

/// Chat-bubble style transaction row used in `WalletHistoryContentView`.
///
/// - Withdrawals: right-aligned with purple/cyan gradient background
/// - Deposits: left-aligned with translucent gray background
///
/// Each bubble shows: type chip with arrow icon, amount, and time + status.
/// When `bridgePhase` is non-empty it takes precedence over `status` and
/// shows the L1→L2 stealth bridge phase instead.
struct TransactionBubble: View {
    let direction: TransactionDirection
    let amount: String              // e.g. "$25.23" or "-$37.25"
    let timeLabel: String           // e.g. "16:42"
    let status: String              // mirrors WalletConnectContext txStatus
    let errorMessage: String?
    let walletImageUrl: String?
    /// Flow-phase indicator. Non-empty to drive phase-specific copy + icon.
    /// Deposit phases: "detecting" | "sweeping" | "claiming" | "stalled" | "done" | "failed"
    /// Withdrawal phases: "submitting" | "l2_mined" | "awaiting_proven" | "finalizing_l1" | "done" | "failed"
    /// Withdrawal only: "awaiting_proven_stalled" (subline flips to "Taking longer than usual").
    var bridgePhase: String = ""
    /// Optional bridge progress payload. When non-nil and isExpandable=true,
    /// the bubble renders a tappable dot row + collapsible per-step timeline.
    /// Used for deposits only today.
    var progress: BridgeProgress? = nil
    /// When true the bubble starts in the expanded state on first render —
    /// used by WalletHistoryContentView for the most recent in-flight deposit
    /// so the user immediately sees the timeline without tapping.
    var initiallyExpanded: Bool = false
    /// L1 tx hash surfaced on the `done` phase for withdrawals. When present,
    /// a tappable "View on Etherscan" link appears below the amount row.
    var l1TxHash: String? = nil
    /// Invoked when the user taps the "View on Etherscan" link. The TS layer
    /// resolves the correct explorer URL from the chain ID.
    var onOpenExplorer: ((String) -> Void)? = nil
    /// Invoked when the user taps "Retry finalization" on a failed withdrawal.
    /// The closure receives the tx hash that identifies the record.
    var onRetryTap: ((String) -> Void)? = nil
    /// Transaction identifier used by retry callbacks. For withdrawals this is
    /// typically the `l2TxHash` (authoritative key in WithdrawalStore).
    var retryHandle: String? = nil
    /// Invoked when the chat bubble itself is tapped.
    var onTap: (() -> Void)? = nil

    @State private var didInitializeExpansion: Bool = false
    @State private var isExpanded: Bool = false
    @State private var retryInFlight: Bool = false

    var body: some View {
        HStack(alignment: .bottom, spacing: 4) {
            if direction == .deposit {
                walletAvatar
                bubble
                Spacer(minLength: 0)
            } else {
                Spacer(minLength: 0)
                bubble
                walletAvatar
            }
        }
        .onAppear {
            // Initialize expansion exactly once per bubble lifetime so phase
            // updates don't reset the user's manual collapse choice.
            if !didInitializeExpansion {
                didInitializeExpansion = true
                isExpanded = initiallyExpanded
            }
        }
    }

    // MARK: - Bubble

    private var bubble: some View {
        VStack(alignment: direction == .deposit ? .leading : .trailing, spacing: 8) {
            typeChip
            amountSection
            if direction == .withdrawal {
                if bridgePhase == "done", let hash = l1TxHash, !hash.isEmpty {
                    explorerLinkRow(hash)
                } else if bridgePhase == "failed" {
                    retryRow
                }
            }
            if direction != .deposit, let progress = progress, progress.isExpandable {
                progressSection(progress)
            }
        }
        .padding(12)
        .frame(minWidth: 150, idealWidth: 200, maxWidth: 240, alignment: direction == .deposit ? .leading : .trailing)
        .background(bubbleBackground)
        .clipShape(BubbleShape(direction: direction))
        .contentShape(BubbleShape(direction: direction))
        .onTapGesture {
            onTap?()
        }
    }

    // MARK: - Withdrawal-specific rows

    @ViewBuilder
    private func explorerLinkRow(_ hash: String) -> some View {
        Button(action: { onOpenExplorer?(hash) }) {
            HStack(spacing: 4) {
                Text("View on Etherscan")
                    .font(.appMicro)
                    .foregroundColor(Color.white.opacity(0.85))
                Image(systemName: "arrow.up.right.square")
                    .font(.appMicro)
                    .foregroundColor(Color.white.opacity(0.85))
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("View L1 transaction on Etherscan, tap to open")
    }

    @ViewBuilder
    private var retryRow: some View {
        Button(action: {
            guard let h = retryHandle, !retryInFlight else { return }
            retryInFlight = true
            onRetryTap?(h)
            // Re-enable the button after a short cooldown so the user can tap
            // again if the fresh POST also failed. The tracker owns the longer
            // backoff; this is just local button debounce.
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
                retryInFlight = false
            }
        }) {
            HStack(spacing: 6) {
                if retryInFlight {
                    ProgressView()
                        .tint(.white)
                        .scaleEffect(0.6)
                        .frame(width: 12, height: 12)
                    Text("Retrying…")
                        .font(.appMicro)
                        .foregroundColor(.white)
                } else {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(.white)
                    Text("Retry finalization")
                        .font(.appMicro)
                        .foregroundColor(.white)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: 8)
                    .fill(Color.white.opacity(retryInFlight ? 0.08 : 0.18))
            )
        }
        .buttonStyle(.plain)
        .disabled(retryInFlight || retryHandle == nil)
        .accessibilityLabel(
            retryInFlight
                ? "Retrying finalization"
                : "Retry finalization — re-submit this withdrawal to the relayer"
        )
    }

    // MARK: - Progress Section

    /// Whether every step in the progress is complete (all "done").
    private func allStepsDone(_ steps: [ProgressStep]) -> Bool {
        steps.allSatisfy { $0.state == "done" }
    }

    private func progressSection(_ progress: BridgeProgress) -> some View {
        let completed = allStepsDone(progress.steps)

        return VStack(alignment: .leading, spacing: 8) {
            // Tap target: for in-progress deposits show the dot row + current
            // label; for completed deposits show a compact "Transactions" row.
            Button(action: {
                withAnimation(.spring(response: 0.32, dampingFraction: 0.85)) {
                    isExpanded.toggle()
                }
            }) {
                if completed {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.up.right.square")
                            .font(.system(size: 10))
                            .foregroundColor(AppTheme.secondaryText)
                        Text("Transactions")
                            .font(.appMicro)
                            .foregroundColor(AppTheme.secondaryText)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                        Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        dotRow(progress.steps)
                        HStack(spacing: 6) {
                            Text(progress.currentLabel)
                                .font(.appMicro)
                                .foregroundColor(AppTheme.secondaryText)
                                .lineLimit(1)
                            Spacer(minLength: 0)
                            Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                                .font(.system(size: 9, weight: .semibold))
                                .foregroundColor(AppTheme.secondaryText)
                        }
                    }
                }
            }
            .buttonStyle(.plain)

            if isExpanded {
                expandedTimeline(progress.steps)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .padding(.top, 4)
    }

    private func dotRow(_ steps: [ProgressStep]) -> some View {
        HStack(spacing: 4) {
            ForEach(Array(steps.enumerated()), id: \.offset) { idx, step in
                progressDot(step.state)
                if idx < steps.count - 1 {
                    progressBar(filled: steps[idx].state == "done")
                }
            }
        }
    }

    @ViewBuilder
    private func progressDot(_ state: String) -> some View {
        switch state {
        case "done":
            Circle()
                .fill(Color(hex: "#22C55E"))
                .frame(width: 8, height: 8)
        case "current":
            ZStack {
                Circle()
                    .stroke(Color.white.opacity(0.25), lineWidth: 1)
                    .frame(width: 12, height: 12)
                ProgressView()
                    .tint(.white)
                    .scaleEffect(0.45)
            }
        case "failed":
            Circle()
                .fill(Color(hex: "#EF4444"))
                .frame(width: 8, height: 8)
        case "stalled":
            Circle()
                .fill(Color(hex: "#F59E0B"))
                .frame(width: 8, height: 8)
        default:  // pending
            Circle()
                .fill(Color.white.opacity(0.15))
                .frame(width: 8, height: 8)
        }
    }

    private func progressBar(filled: Bool) -> some View {
        Rectangle()
            .fill(filled ? Color(hex: "#22C55E") : Color.white.opacity(0.15))
            .frame(height: 2)
    }

    private func expandedTimeline(_ steps: [ProgressStep]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                HStack(spacing: 8) {
                    stepIcon(step.state)
                    Text(step.label)
                        .font(.appMicro)
                        .foregroundColor(stepLabelColor(step.state))
                    Spacer(minLength: 0)
                    if step.explorerUrl != nil {
                        Image(systemName: "arrow.up.right.square")
                            .font(.system(size: 10))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture {
                    if let urlString = step.explorerUrl,
                       let url = URL(string: urlString) {
                        UIApplication.shared.open(url)
                    }
                }
            }
        }
        .padding(.top, 4)
    }

    @ViewBuilder
    private func stepIcon(_ state: String) -> some View {
        switch state {
        case "done":
            Image(systemName: "checkmark.circle.fill")
                .font(.appCaption)
                .foregroundColor(Color(hex: "#22C55E"))
        case "current":
            ProgressView()
                .tint(.white)
                .scaleEffect(0.55)
                .frame(width: 12, height: 12)
        case "failed":
            Image(systemName: "xmark.circle.fill")
                .font(.appCaption)
                .foregroundColor(Color(hex: "#EF4444"))
        case "stalled":
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.appCaption)
                .foregroundColor(Color(hex: "#F59E0B"))
        default:  // pending
            Image(systemName: "circle")
                .font(.appCaption)
                .foregroundColor(Color.white.opacity(0.25))
        }
    }

    private func stepLabelColor(_ state: String) -> Color {
        switch state {
        case "done":
            return Color.white.opacity(0.85)
        case "current":
            return Color.white
        case "failed":
            return Color(hex: "#EF4444")
        case "stalled":
            return Color(hex: "#F59E0B")
        default:
            return AppTheme.secondaryText
        }
    }

    // MARK: - Type Chip

    private var typeChip: some View {
        HStack(spacing: 4) {
            if direction == .deposit {
                Image(systemName: "arrow.down.to.line.compact")
                    .font(.appMicro)
                    .foregroundColor(.white)
            }

            Text(direction == .deposit ? "Deposit" : "Withdrawal")
                .font(.appMicro)
                .foregroundColor(.white)
                .tracking(-0.11)

            if direction == .withdrawal {
                Image(systemName: "arrow.up.to.line.compact")
                    .font(.appMicro)
                    .foregroundColor(.white)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: Color.white.opacity(0.03),
            shadowColor: .black.opacity(0.1),
            shadowRadius: 5.5
        ))
    }

    // MARK: - Amount + Status

    private var amountSection: some View {
        VStack(alignment: direction == .deposit ? .leading : .trailing, spacing: 4) {
            Text(amount)
                .font(.appTitleMedium)
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(1)
                .minimumScaleFactor(0.7)

            HStack(spacing: 8) {
                Text(displayLabel)
                    .font(.appMicro)
                    .foregroundColor(AppTheme.secondaryText)
                    .tracking(-0.121)
                    .lineLimit(1)

                statusIcon
            }
            .padding(.horizontal, 4)
        }
    }

    /// What text appears next to the status icon — when the bridge is active
    /// it overrides the time/status label with the current phase.
    private var displayLabel: String {
        if direction == .deposit {
            return depositDisplayLabel
        }

        if !bridgePhase.isEmpty {
            switch bridgePhase {
            // Withdrawal phases (distinct strings so no collision with deposit)
            case "submitting":        return "Submitting"
            case "l2_mined":          return "Processing"
            case "awaiting_proven":   return "Processing"
            case "awaiting_proven_stalled":
                return "Taking longer than usual"
            case "finalizing_l1":     return "Finalizing on L1"
            // Shared terminal phases
            case "done":      return timeLabel
            case "failed":    return errorMessage ?? "Failed"
            default:          return timeLabel
            }
        }
        switch status {
        case "awaiting_signature": return "Awaiting signature"
        case "pending":            return "Sending"
        case "confirmed":          return timeLabel
        case "failed":             return "Failed"
        default:                   return timeLabel
        }
    }

    private var depositDisplayLabel: String {
        if !bridgePhase.isEmpty {
            switch bridgePhase {
            case "detecting", "sweeping", "claiming":
                return "Pending"
            case "stalled":
                return "Bridge stalled"
            case "done":
                return timeLabel
            case "failed":
                return errorMessage ?? "Failed"
            default:
                return timeLabel
            }
        }

        switch status {
        case "awaiting_signature":
            return "Awaiting signature"
        case "pending":
            return "Pending"
        case "confirmed":
            return timeLabel
        case "failed":
            return "Failed"
        default:
            return timeLabel
        }
    }

    @ViewBuilder
    private var statusIcon: some View {
        if direction == .deposit {
            depositStatusIcon
        } else if !bridgePhase.isEmpty {
            withdrawalStatusIcon
        } else {
            defaultStatusIcon
        }
    }

    @ViewBuilder
    private var depositStatusIcon: some View {
        if !bridgePhase.isEmpty {
            switch bridgePhase {
            case "detecting", "sweeping", "claiming":
                ProgressView()
                    .tint(AppTheme.secondaryText)
                    .scaleEffect(0.55)
            case "stalled":
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.appMicro)
                    .foregroundColor(Color(hex: "#F59E0B"))
            case "done":
                doubleCheckIcon
            case "failed":
                Image(systemName: "xmark.circle.fill")
                    .font(.appMicro)
                    .foregroundColor(Color(hex: "#EF4444"))
            default:
                EmptyView()
            }
        } else {
            switch status {
            case "awaiting_signature", "pending":
                ProgressView()
                    .tint(AppTheme.secondaryText)
                    .scaleEffect(0.55)
            case "confirmed":
                doubleCheckIcon
            case "failed":
                Image(systemName: "xmark.circle.fill")
                    .font(.appMicro)
                    .foregroundColor(Color(hex: "#EF4444"))
            default:
                EmptyView()
            }
        }
    }

    @ViewBuilder
    private var withdrawalStatusIcon: some View {
        switch bridgePhase {
        case "submitting", "l2_mined", "awaiting_proven", "finalizing_l1":
            ProgressView()
                .tint(AppTheme.secondaryText)
                .scaleEffect(0.55)
        case "awaiting_proven_stalled":
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.appMicro)
                .foregroundColor(Color(hex: "#F59E0B"))
        case "done":
            Image(systemName: "checkmark")
                .font(.appMicro)
                .foregroundColor(Color(hex: "#22C55E"))
        case "failed":
            Image(systemName: "xmark.circle.fill")
                .font(.appMicro)
                .foregroundColor(Color(hex: "#EF4444"))
        default:
            EmptyView()
        }
    }

    @ViewBuilder
    private var defaultStatusIcon: some View {
        switch status {
        case "awaiting_signature", "pending":
            ProgressView()
                .tint(AppTheme.secondaryText)
                .scaleEffect(0.55)
        case "confirmed":
            Image(systemName: "checkmark")
                .font(.appMicro)
                .foregroundColor(Color(hex: "#22C55E"))
        case "failed":
            Image(systemName: "xmark.circle.fill")
                .font(.appMicro)
                .foregroundColor(Color(hex: "#EF4444"))
        default:
            EmptyView()
        }
    }

    private var doubleCheckIcon: some View {
        HStack(spacing: -4) {
            Image(systemName: "checkmark")
            Image(systemName: "checkmark")
        }
        .font(.appMicro)
        .foregroundColor(Color(hex: "#22C55E"))
    }

    // MARK: - Background

    @ViewBuilder
    private var bubbleBackground: some View {
        if direction == .withdrawal {
            AppTheme.purpleCyanGradient
        } else {
            Color(red: 253/255, green: 253/255, blue: 253/255).opacity(0.1)
        }
    }

    // MARK: - Wallet Avatar

    @ViewBuilder
    private var walletAvatar: some View {
        if let url = walletImageUrl, let imageURL = URL(string: url) {
            AsyncImage(url: imageURL) { phase in
                switch phase {
                case .success(let image):
                    image
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                default:
                    Color.white.opacity(0.05)
                }
            }
            .frame(width: 40, height: 40)
            .clipShape(Circle())
        } else {
            Image(systemName: "wallet.pass")
                .font(.system(size: 16))
                .foregroundColor(.white.opacity(0.3))
                .frame(width: 40, height: 40)
                .background(Color.white.opacity(0.05))
                .clipShape(Circle())
        }
    }
}

/// Chat-bubble shape with three rounded corners and one squared corner adjacent to the avatar.
private struct BubbleShape: Shape {
    let direction: TransactionDirection
    let cornerRadius: CGFloat = 12

    func path(in rect: CGRect) -> Path {
        let r = cornerRadius
        var path = Path()

        if direction == .deposit {
            // Squared bottom-left (next to avatar on the left)
            path.move(to: CGPoint(x: 0, y: 0))
            path.addLine(to: CGPoint(x: rect.width - r, y: 0))
            path.addArc(
                center: CGPoint(x: rect.width - r, y: r),
                radius: r,
                startAngle: .degrees(-90),
                endAngle: .degrees(0),
                clockwise: false
            )
            path.addLine(to: CGPoint(x: rect.width, y: rect.height - r))
            path.addArc(
                center: CGPoint(x: rect.width - r, y: rect.height - r),
                radius: r,
                startAngle: .degrees(0),
                endAngle: .degrees(90),
                clockwise: false
            )
            path.addLine(to: CGPoint(x: 0, y: rect.height))
            path.closeSubpath()
        } else {
            // Squared bottom-right (next to avatar on the right)
            path.move(to: CGPoint(x: r, y: 0))
            path.addLine(to: CGPoint(x: rect.width, y: 0))
            path.addLine(to: CGPoint(x: rect.width, y: rect.height))
            path.addLine(to: CGPoint(x: r, y: rect.height))
            path.addArc(
                center: CGPoint(x: r, y: rect.height - r),
                radius: r,
                startAngle: .degrees(90),
                endAngle: .degrees(180),
                clockwise: false
            )
            path.addLine(to: CGPoint(x: 0, y: r))
            path.addArc(
                center: CGPoint(x: r, y: r),
                radius: r,
                startAngle: .degrees(180),
                endAngle: .degrees(270),
                clockwise: false
            )
            path.closeSubpath()
        }
        return path
    }
}
