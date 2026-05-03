import SwiftUI

struct ActivityTransactionDetailSheet: View {
    let detail: ActivityTxDetail
    var onClose: () -> Void = {}
    var onDelete: () -> Void = {}
    var onCopyLink: () -> Void = {}
    var onShareLink: () -> Void = {}
    var onCancelReclaim: () -> Void = {}
    var onCancelRequest: () -> Void = {}
    var onAccept: () -> Void = {}
    var onDecline: () -> Void = {}
    /// U12: user confirmed Cancel in the disclosure sheet. Forwarded to the
    /// React-side `useActivityRowRemediation.requestCancel`.
    var onRequestRowCancel: () -> Void = {}
    /// U12: user confirmed a Speed Up multiplier. Forwarded to
    /// `useActivityRowRemediation.requestSpeedUp(multiplier)`.
    var onRequestRowSpeedUp: (Double) -> Void = { _ in }

    @State private var dragOffset: CGFloat = 0
    @State private var isDismissing: Bool = false
    @State private var showQR: Bool = false
    @State private var showCancelSheet: Bool = false
    @State private var showSpeedUpSheet: Bool = false

    private let dismissThreshold: CGFloat = 120
    private let dismissDuration: Double = 0.25

    var body: some View {
        ZStack {
            VStack(spacing: 0) {
                SheetDragHandle(opacity: 0.3)
                    .padding(.vertical, 16)
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                    .gesture(dragToDismiss)

                ActivityTxDetailHeader(onClose: dismiss)
                    .padding(.bottom, 32)

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 24) {
                        hero

                        if let paylink = detail.paylink {
                            ActivityTxPaylinkShareSection(
                                claimURL: paylink.claimURL,
                                claimURLSuffix: paylink.claimURLSuffix,
                                onCopy: onCopyLink,
                                onShare: onShareLink,
                                onShowQR: {
                                    withAnimation(.easeOut(duration: 0.2)) { showQR = true }
                                }
                            )

                            Rectangle()
                                .fill(AppTheme.divider)
                                .frame(height: 1)
                        }

                        infoTable

                        if let status = detail.pendingStatus {
                            ActivityTxInfoTable(rows: [
                                ActivityTxInfoRow(label: "Status", value: status)
                            ])
                        }

                        if !detail.steps.isEmpty {
                            ActivityTxPaymentTracking(steps: detail.steps)
                        }

                        if !detail.legs.isEmpty {
                            legsSection
                        }

                        remediationSection

                        bottomActionView
                    }
                    // cancel-ui round-1 NICE-TO-HAVE 5: 140pt clears the
                    // floating tab bar when the sheet has bottom-area
                    // content (remediation buttons, delete button, accept/
                    // decline pair, etc.); 32pt is enough for the bare
                    // `none` case so short receive sheets don't gain
                    // 100+pt of dead scroll space.
                    .padding(.bottom, hasBottomAreaContent ? 140 : 32)
                }
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(
                sheetBackground
                    .clipShape(RoundedCornersShape(radius: 24, corners: [.topLeft, .topRight]))
                    .ignoresSafeArea(edges: .bottom)
            )
            .offset(y: dragOffset)

            if showQR, let paylink = detail.paylink {
                qrOverlay(payload: paylink.claimURL + paylink.claimURLSuffix)
                    .transition(.opacity)
            }
        }
        .colorScheme(.dark)
    }

    // MARK: - Drag to dismiss

    private var dragToDismiss: some Gesture {
        DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .onChanged { value in
                guard !isDismissing else { return }
                setDragOffsetImmediately(max(0, value.translation.height))
            }
            .onEnded { value in
                guard !isDismissing else { return }
                let predicted = value.predictedEndTranslation.height
                if value.translation.height > dismissThreshold || predicted > dismissThreshold * 2 {
                    dismiss()
                } else {
                    withAnimation(.spring(response: 0.35, dampingFraction: 0.85)) {
                        dragOffset = 0
                    }
                }
            }
    }

    private func setDragOffsetImmediately(_ offset: CGFloat) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            dragOffset = offset
        }
    }

    private func dismiss() {
        guard !isDismissing else { return }
        isDismissing = true
        withAnimation(.easeOut(duration: dismissDuration)) {
            dragOffset = UIScreen.main.bounds.height
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + dismissDuration) {
            onClose()
        }
    }

    // MARK: - Hero

    private var hero: some View {
        VStack(spacing: 12) {
            heroIcon

            Text(heroStatusLabel)
                .font(.appBodyMedium)
                .foregroundColor(AppTheme.secondaryText)

            Text(detail.amount)
                .font(.appHero)
                .foregroundColor(.white)
                .minimumScaleFactor(0.6)
                .lineLimit(1)

            heroPill
        }
    }

    @ViewBuilder
    private var heroIcon: some View {
        if let avatar = detail.heroAvatar {
            heroAvatarView(avatar)
        } else {
            switch detail.state {
            case .pending(let progress, _):
                ActivityTxProgressRing(progress: progress, icon: heroSystemIcon)
                    .frame(width: 80, height: 80)
            case .completed, .awaitingClaim, .cancelled, .replaced:
                ZStack {
                    Circle()
                        .fill(Color.white.opacity(0.03))
                        .shadow(color: .black.opacity(0.1), radius: 10.9, x: 0, y: 0)
                    Image(systemName: heroSystemIcon)
                        .font(.appDisplay)
                        .foregroundColor(.white)
                }
                .frame(width: 80, height: 80)
            }
        }
    }

    private func heroAvatarView(_ avatar: ActivityTxAvatar) -> some View {
        ZStack {
            Circle().fill(
                LinearGradient(
                    colors: avatar.colors,
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            )
            Text(String(avatar.name.first.map(String.init) ?? "?").uppercased())
                .font(.appDisplay)
                .foregroundColor(.white)
        }
        .frame(width: 80, height: 80)
    }

    @ViewBuilder
    private var heroPill: some View {
        // U3 (async-send pill): prefer the explicit `highLevelStatus` derived
        // React-side from `detailedStatus` + race terminal state. The
        // `state`-based fallback below stays for legacy rows (deposits,
        // withdrawals, persisted transfers from before async-send).
        if let status = detail.highLevelStatus {
            switch status {
            case .pending:
                if case let .pending(progress, timeRemaining) = detail.state {
                    ActivityTxLoadingBar(progress: progress, timeRemaining: timeRemaining)
                } else {
                    ActivityPendingStatusPill()
                }
            case .successful:
                ActivitySuccessfulStatusPill()
            case .failed:
                ActivityFailedStatusPill()
            case .cancelled:
                ActivityCancelledStatusPill()
            case .replaced:
                ActivityReplacedStatusPill()
            }
        } else {
            switch (detail.kind, detail.state) {
            case (.incomingRequest, _):
                StatusPill(
                    label: "You owe",
                    icon: "clock.fill",
                    labelColor: AppTheme.accentGold,
                    iconColor: AppTheme.accentGold
                )
            case (_, .pending(let progress, let timeRemaining)):
                ActivityTxLoadingBar(progress: progress, timeRemaining: timeRemaining)
            case (_, .completed):
                StatusPill(
                    label: "Successful",
                    icon: "checkmark.seal.fill",
                    labelColor: AppTheme.accentGreen,
                    iconColor: AppTheme.accentGreen
                )
            case (_, .awaitingClaim):
                StatusPill(
                    label: "Awaiting claim",
                    icon: "clock.fill",
                    labelColor: AppTheme.accentGold,
                    iconColor: AppTheme.accentGold
                )
            case (_, .cancelled):
                ActivityCancelledStatusPill()
            case (_, .replaced):
                ActivityReplacedStatusPill()
            }
        }
    }

    private var heroSystemIcon: String {
        switch detail.kind {
        case .deposit: return "arrow.down.to.line"
        case .withdrawal: return "arrow.up.to.line"
        case .transferSent: return "arrowshape.turn.up.right.fill"
        case .transferReceived: return "arrowshape.turn.up.left.fill"
        case .paylink: return "link"
        case .incomingRequest: return "clock.fill"
        }
    }

    private var heroStatusLabel: String {
        if let override = detail.heroSubtitleOverride { return override }
        switch detail.kind {
        case .paylink: return "Payment link"
        default:
            break
        }
        switch (detail.kind, detail.state) {
        case (_, .cancelled): return "Cancelled"
        case (_, .replaced): return "Replaced"
        case (_, .completed):
            switch detail.kind {
            case .deposit: return "Deposited"
            case .withdrawal: return "Withdrawn"
            case .transferSent: return "Sent"
            case .transferReceived: return "Received"
            case .paylink: return "Payment link"
            case .incomingRequest: return "Requesting"
            }
        case (.deposit, _): return "Depositing..."
        case (.withdrawal, _): return "Withdrawing..."
        case (.transferSent, _): return "Sending..."
        case (.transferReceived, _): return "Receiving..."
        case (.paylink, _): return "Payment link"
        case (.incomingRequest, _): return "Requesting"
        }
    }

    // MARK: - Info table

    @ViewBuilder
    private var infoTable: some View {
        if let override = detail.infoRowsOverride {
            ActivityTxInfoTable(rows: override)
        } else if let paylink = detail.paylink {
            ActivityTxInfoTable(rows: paylinkInfoRows(paylink))
        } else {
            ActivityTxInfoTable(rows: defaultInfoRows())
        }
    }

    /// Default "Created on / Transaction ID" rows, optionally extended with a
    /// "Cancelled by Tx ID" / "Replaced by Tx ID" row when the row's race
    /// terminalized as `mined-as-replacement`. The replacement-leg hash is
    /// already on the wire DTO via `RowRemediationState.replacementTxHash`;
    /// we only render the row when the terminal classification matches so
    /// the `mined-as-original` path (where the cancel/speedup *failed*)
    /// doesn't mislabel the failed replacement as "Cancelled by".
    private func defaultInfoRows() -> [ActivityTxInfoRow] {
        var rows: [ActivityTxInfoRow] = [
            ActivityTxInfoRow(label: "Created on", value: detail.createdOn),
            ActivityTxInfoRow(label: "Transaction ID", value: detail.transactionId),
        ]
        if let r = detail.remediation,
           let terminal = r.terminalKind,
           let hash = r.replacementTxHash, !hash.isEmpty
        {
            switch terminal {
            case .minedAsReplacement(let leg):
                let label = leg == .speedup ? "Replaced by Tx ID" : "Cancelled by Tx ID"
                rows.append(
                    ActivityTxInfoRow(label: label, value: shortenedTxId(hash))
                )
            default:
                break
            }
        }
        return rows
    }

    private func shortenedTxId(_ hash: String) -> String {
        guard hash.count > 12 else { return hash }
        let prefix = hash.prefix(6)
        let suffix = hash.suffix(4)
        return "\(prefix)…\(suffix)"
    }

    private func paylinkInfoRows(_ paylink: ActivityTxPaylinkInfo) -> [ActivityTxInfoRow] {
        var rows: [ActivityTxInfoRow] = [
            ActivityTxInfoRow(label: "From", value: detail.counterparty),
            ActivityTxInfoRow(label: "Claim method", value: paylink.claimMethod),
        ]
        if !paylink.claimableBy.isEmpty {
            rows.append(ActivityTxInfoRow(label: "Claimable by", value: paylink.claimableBy))
        }
        return rows
    }

    // MARK: - Cancel/Speed-up legs (U10)
    //
    // Render race-leg sibling rows under the original tx, visually paired:
    // smaller font, indented, header "Cancel attempt" or "Speed-up attempt".
    // Mirrors the deposit/withdrawal pairing precedent from BridgeActivityFeed.

    private var legsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(detail.legs) { leg in
                legRow(leg)
            }
        }
        .padding(.leading, 16)
    }

    @ViewBuilder
    private func legRow(_ leg: ActivityTxLegRow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(legHeader(for: leg.leg))
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)

            HStack(spacing: 8) {
                legStatusPill(for: leg.state)
                Spacer(minLength: 0)
            }
        }
        .padding(.vertical, 8)
        .padding(.horizontal, 12)
        .background(
            RoundedRectangle(cornerRadius: 8)
                .fill(AppTheme.cardSurface)
        )
    }

    private func legHeader(for leg: ActivityTxLegKind) -> String {
        switch leg {
        case .send: return "Original transaction"
        case .cancel: return "Cancel attempt"
        case .speedup: return "Speed-up attempt"
        }
    }

    @ViewBuilder
    private func legStatusPill(for state: ActivityTxState) -> some View {
        switch state {
        case .pending(_, let timeRemaining):
            StatusPill(
                label: timeRemaining.isEmpty ? "Pending" : timeRemaining,
                icon: "clock.fill",
                labelColor: AppTheme.accentGold,
                iconColor: AppTheme.accentGold
            )
        case .completed:
            StatusPill(
                label: "Successful",
                icon: "checkmark.seal.fill",
                labelColor: AppTheme.accentGreen,
                iconColor: AppTheme.accentGreen
            )
        case .awaitingClaim:
            StatusPill(
                label: "Awaiting claim",
                icon: "clock.fill",
                labelColor: AppTheme.accentGold,
                iconColor: AppTheme.accentGold
            )
        case .cancelled:
            ActivityCancelledStatusPill()
        case .replaced:
            ActivityReplacedStatusPill()
        }
    }

    // MARK: - Bottom action

    private var resolvedBottomAction: ActivityTxBottomAction {
        if let action = detail.bottomAction { return action }
        switch (detail.kind, detail.state) {
        case (.paylink, .awaitingClaim): return .cancelReclaim
        case (_, .completed), (_, .awaitingClaim), (_, .cancelled), (_, .replaced):
            return .delete
        case (_, .pending): return .none
        }
    }

    /// True when the sheet renders any bottom-area content that needs
    /// clearance from the floating tab bar — bottom action button,
    /// remediation buttons / spinner / terminal pill. Used to gate the
    /// ScrollView's bottom inset.
    private var hasBottomAreaContent: Bool {
        if case .none = resolvedBottomAction {
            return detail.remediation != nil
        }
        return true
    }

    // MARK: - U12 Remediation (Cancel + Speed Up)

    @ViewBuilder
    private var remediationSection: some View {
        if let r = detail.remediation {
            VStack(spacing: 12) {
                if let terminal = r.terminalKind {
                    TxRaceTerminalPill(
                        kind: terminal,
                        originalStillPending: r.originalStillPending
                    )
                } else if let phase = r.provingPhase, let leg = r.inFlight {
                    inFlightStatusView(leg: leg, phase: phase, transitional: r.transitionalCopy)
                } else {
                    remediationButtons(state: r)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .sheet(isPresented: $showCancelSheet) {
                CancelConfirmSheet(
                    estimatedFee: r.cancelFeeEstimate,
                    onConfirm: {
                        showCancelSheet = false
                        onRequestRowCancel()
                    },
                    onClose: { showCancelSheet = false }
                )
                .modifier(RemediationSheetPresentationModifier(height: 420))
            }
            .sheet(isPresented: $showSpeedUpSheet) {
                SpeedUpConfirmSheet(
                    feeEstimates: r.speedUpFeeEstimates,
                    onConfirm: { multiplier in
                        showSpeedUpSheet = false
                        onRequestRowSpeedUp(multiplier)
                    },
                    onClose: { showSpeedUpSheet = false }
                )
                .modifier(RemediationSheetPresentationModifier(height: 540))
            }
        }
    }

    private func remediationButtons(state r: RowRemediationState) -> some View {
        VStack(alignment: .center, spacing: 8) {
            HStack(spacing: 12) {
                if detail.canShowCancel {
                    PrimaryGradientButton(
                        title: "Cancel",
                        style: .dark,
                        action: { showCancelSheet = true }
                    )
                    .accessibilityIdentifier("activity-row-cancel")
                }
                if detail.canShowSpeedUp {
                    PrimaryGradientButton(
                        title: "Speed up",
                        action: { showSpeedUpSheet = true }
                    )
                    .accessibilityIdentifier("activity-row-speedup")
                }
            }
            // cancel-ui round-1 SHOULD-FIX 3: gate the eligibility microcopy
            // on the PRECISE eligibility (`r.canCancel/canSpeedUp` from the
            // hook), not the coarse visibility flag (`detail.canShow*`). The
            // buttons stay on the coarse flag per the activity-row
            // visibility-vs-action split (continuous affordance), but the
            // microcopy must reflect actual actionability so the user isn't
            // promised an action that's transiently unavailable (e.g. early
            // MINING window before patchTxHashForQueue, another prove in
            // flight, TTL-evicted PendingTxRecord).
            if let copy = eligibilityMicrocopy(state: r) {
                Text(copy)
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
        }
    }

    private func eligibilityMicrocopy(state r: RowRemediationState) -> String? {
        let cancel = detail.canShowCancel && r.canCancel
        let speedUp = detail.canShowSpeedUp && r.canSpeedUp
        if cancel && speedUp {
            return "You can cancel or speed up until your payment mines."
        }
        if cancel {
            return "You can cancel until your payment mines."
        }
        if speedUp {
            return "You can speed up until your payment mines."
        }
        return nil
    }

    private func inFlightStatusView(
        leg: ActivityTxLegKind,
        phase: ProvingPhase,
        transitional: String?
    ) -> some View {
        let copy: String
        if let transitional, !transitional.isEmpty {
            copy = transitional
        } else if leg == .cancel {
            copy = phase == .preparing ? "Preparing cancellation…" : "Cancelling…"
        } else {
            copy = phase == .preparing ? "Preparing speed up…" : "Speeding up…"
        }
        return HStack(spacing: 10) {
            RotatingSpinnerIcon(size: 16, color: AppTheme.primaryText)
            Text(copy)
                .font(.appBody)
                .foregroundColor(AppTheme.primaryText)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
        )
    }

    @ViewBuilder
    private var bottomActionView: some View {
        switch resolvedBottomAction {
        case .delete:
            DestructiveActionButton(title: "Delete transaction", identifier: "tx-detail-delete", action: onDelete)
        case .cancelReclaim:
            DestructiveActionButton(title: "Cancel & reclaim funds", identifier: "tx-detail-cancel-reclaim", action: onCancelReclaim)
        case .cancelRequest:
            DestructiveActionButton(title: "Cancel request", identifier: "tx-detail-cancel-request", action: onCancelRequest)
        case .acceptDecline:
            HStack(spacing: 12) {
                PrimaryGradientButton(title: "Decline", style: .dark, action: onDecline)
                PrimaryGradientButton(title: "Accept", action: onAccept)
            }
        case .none:
            EmptyView()
        }
    }

    // MARK: - QR overlay

    private func qrOverlay(payload: String) -> some View {
        ZStack {
            Color(hex: "#030303").opacity(0.85)
                .ignoresSafeArea()
                .onTapGesture {
                    withAnimation(.easeIn(duration: 0.15)) { showQR = false }
                }

            QRCodeCard(payload: payload, displayLabel: payload)
                .padding(.horizontal, 24)
                .onTapGesture {
                    withAnimation(.easeIn(duration: 0.15)) { showQR = false }
                }
        }
    }

    private var sheetBackground: some View {
        ZStack {
            Color(hex: "#0D0B17")
            RadialGradient(
                gradient: Gradient(stops: [
                    .init(color: Color(hex: "#633AFF").opacity(0.3), location: 0.00),
                    .init(color: Color(hex: "#5228E0").opacity(0.2), location: 0.35),
                    .init(color: AppTheme.surfaceDark.opacity(0.0), location: 0.9),
                ]),
                center: UnitPoint(x: 0.5, y: 0.0),
                startRadius: 0,
                endRadius: 480
            )
        }
    }
}

/// Presentation modifier shared by `CancelConfirmSheet` and
/// `SpeedUpConfirmSheet`. Mirrors the `ConfirmSheetPresentationModifier`
/// pattern from the send-screen ContactAmountFlow.
private struct RemediationSheetPresentationModifier: ViewModifier {
    let height: CGFloat

    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .presentationDetents([.height(height)])
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(24)
                .presentationBackground(AppTheme.background)
        } else if #available(iOS 16.0, *) {
            content
                .presentationDetents([.height(height)])
                .presentationDragIndicator(.visible)
        } else {
            content
        }
    }
}
