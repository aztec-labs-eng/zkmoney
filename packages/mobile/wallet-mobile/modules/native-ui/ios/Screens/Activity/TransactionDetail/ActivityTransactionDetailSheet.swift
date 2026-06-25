import SwiftUI

struct ActivityTransactionDetailSheet: View {
    let detail: ActivityTxDetail
    var onClose: () -> Void = {}
    var onCopyLink: () -> Void = {}
    var onShareLink: () -> Void = {}
    var onCancelReclaim: () -> Void = {}
    var onCancelRequest: () -> Void = {}
    var onAccept: () -> Void = {}
    var onDecline: () -> Void = {}
    /// user confirmed Cancel in the disclosure sheet. Forwarded to the
    /// React-side `useActivityRowRemediation.requestCancel`.
    var onRequestRowCancel: () -> Void = {}
    var onOpenExplorer: (String) -> Void = { _ in }
    /// User tapped the contact-identity hero. React closes the tx-detail
    /// sheet and navigates to the contact's chat in the payments tab
    /// (`?openContactId=<id>`). Only fires when `detail.contact != nil`
    /// — rows without a resolved counterparty keep the legacy icon hero,
    /// which is not tappable.
    var onShowContact: () -> Void = {}

    /// transfer-kind rows (send / receive / paylink-
    /// create / incoming request) drop the per-stage proving feed + pending-
    /// status info row + progress ring. Bridge-kind rows (deposit / withdrawal)
    /// keep them — their L1/L2 phase tracking is meaningful in the sheet.
    /// `incomingRequest` is treated as transfer-kind because its UX shape is
    /// the same (no L1/L2 phase tracking).
    private func isTransferKind(_ kind: ActivityTxKind) -> Bool {
        switch kind {
        case .transferSent, .transferReceived, .paylink, .incomingRequest:
            return true
        case .deposit, .withdrawal:
            return false
        }
    }

    @State private var dragOffset: CGFloat = 0
    @State private var isDismissing: Bool = false
    @State private var showQR: Bool = false
    @State private var showCancelSheet: Bool = false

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

                        // per-stage status + step
                        // feed gated to bridge-kind rows. Transfer-kind
                        // rows lock the user in the in-flow modal during
                        // proving, so they don't need the sheet's per-stage
                        // surfaces (the activity feed shows a generic
                        // "Sending…" chip; the sheet stays terminal-focused).
                        if !isTransferKind(detail.kind) {
                            if let status = detail.pendingStatus {
                                ActivityTxInfoTable(rows: [
                                    ActivityTxInfoRow(label: "Status", value: status)
                                ])
                            }

                            if !detail.steps.isEmpty {
                                ActivityTxPaymentTracking(steps: detail.steps)
                            }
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
        // UIScrollView's default `delaysContentTouches = true` swallows
        // the SwiftUI Button press state for ~150ms while it watches for
        // a scroll gesture, so `ScaleButtonStyle`'s press animation
        // never paints on Copy / Share / QR taps inside this sheet.
        // The helper turns the delay off on every UIScrollView in the
        // window, mirroring the same fix applied on the home / contact /
        // payment-amount screens.
        .disableScrollViewTouchDelay()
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
    //
    // Two flavors:
    //  - Contact-identity hero (when `detail.contact != nil`): avatar +
    //    "<caption>" + amount + pill. The avatar + caption block is wrapped
    //    in a Button so tapping it opens `ContactProfileSheet` (delete-able
    //    from there). Replaces the up/down-arrow icon at the user's request.
    //  - Legacy icon hero (deposits, withdrawals, paylinks pre-claim, and
    //    transfers whose counterparty doesn't resolve to a saved contact):
    //    keeps the SF-symbol icon block.

    private var hero: some View {
        VStack(spacing: 12) {
            if detail.contact != nil {
                contactHeroBlock
            } else {
                heroIcon
                Text(heroStatusLabel)
                    .font(.appBodyMedium)
                    .foregroundColor(AppTheme.secondaryText)
            }

            Text(detail.amount)
                .font(.appHero)
                .foregroundColor(heroAmountColor)
                .minimumScaleFactor(0.6)
                .lineLimit(1)

            heroPill
        }
    }

    /// Contact-bearing rows: avatar + name + handle stack (mirrors the
    /// chat-bubble detail sheet's hero). The caption-style heroStatusLabel
    /// ("Sent" / "Received") is dropped here — the amount sign and pill
    /// already convey direction/status, and surfacing name + handle as
    /// dedicated lines is what the design calls for.
    @ViewBuilder
    private var contactHeroBlock: some View {
        if let contact = detail.contact {
            Button(action: onShowContact) {
                VStack(spacing: 8) {
                    GradientInitialAvatar(
                        name: contact.name,
                        colors: contact.avatarColors,
                        size: 80
                    )
                    VStack(spacing: 2) {
                        Text(contact.name)
                            .font(.appCardTitle)
                            .foregroundColor(.white)
                            .lineLimit(1)
                        Text(contact.displayHandle)
                            .font(.appCaption)
                            .foregroundColor(AppTheme.secondaryText)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open \(contact.name)'s chat")
        }
    }

    @ViewBuilder
    private var heroIcon: some View {
        if let avatar = detail.heroAvatar {
            heroAvatarView(avatar)
        } else {
            switch detail.state {
            case .pending(let progress, _):
                // transfer-kind rows render the
                // static icon block while pending — no progress ring,
                // since the in-flow modal owns the proving UX. Bridge-kind
                // rows (deposit / withdrawal) keep the ring because their
                // L1/L2 phase progress is meaningful in the sheet.
                if isTransferKind(detail.kind) {
                    staticHeroIconBlock
                } else {
                    ActivityTxProgressRing(progress: progress, icon: heroSystemIcon)
                        .frame(width: 80, height: 80)
                }
            case .completed, .awaitingClaim, .cancelled, .replaced:
                staticHeroIconBlock
            }
        }
    }

    private var staticHeroIconBlock: some View {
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
        // prefer the explicit `highLevelStatus` derived
        // React-side from `detailedStatus` + race terminal state. The
        // `state`-based fallback below stays for legacy rows (deposits,
        // withdrawals, persisted transfers from before async-send).
        //
        // while pending, transfer-kind rows render
        // the simple `ActivityPendingStatusPill` instead of the loading bar.
        // Bridge-kind rows keep the loading bar so L1/L2 phase progress is
        // visible in the sheet.
        if detail.kind == .paylink, let paylinkStatus = detail.paylink?.paylinkStatus {
            // Paylink rows: show the claim lifecycle (Claimed / Awaiting claim /
            // Refunded / Expired) rather than the generic "Successful", which only
            // reflects that the create tx mined — not whether it was claimed.
            StatusPill(
                label: paylinkStatus.label,
                icon: paylinkStatus.icon,
                labelColor: paylinkStatus.accent,
                iconColor: paylinkStatus.accent
            )
        } else if let status = detail.highLevelStatus {
            switch status {
            case .pending:
                if isTransferKind(detail.kind) {
                    ActivityPendingStatusPill()
                } else if case let .pending(progress, timeRemaining) = detail.state {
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
                if isTransferKind(detail.kind) {
                    ActivityPendingStatusPill()
                } else {
                    ActivityTxLoadingBar(progress: progress, timeRemaining: timeRemaining)
                }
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

    private var heroAmountColor: Color {
        switch detail.kind {
        case .deposit:
            return AppTheme.accentGreen
        default:
            return .white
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
    /// "Cancelled by Tx ID" row when the row's cancel race terminalized as
    /// `mined-as-replacement`. The replacement-leg hash is already on the
    /// wire DTO via `RowRemediationState.replacementTxHash`; we only
    /// render the row when the terminal classification matches so the
    /// `mined-as-original` path (where the cancel *failed*) doesn't
    /// mislabel the failed replacement as "Cancelled by".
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
            case .minedAsReplacement:
                rows.append(
                    ActivityTxInfoRow(label: "Cancelled by Tx ID", value: shortenedTxId(hash))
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

    // MARK: - Cancel legs
    //
    // Render cancel race-leg sibling rows under the original tx, visually
    // paired: smaller font, indented, header "Cancel attempt". Mirrors the
    // deposit/withdrawal pairing precedent from BridgeActivityFeed.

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
        // Only paylinks awaiting claim get a destructive CTA — the sender can
        // cancel and reclaim the funds before the recipient claims. Every
        // other terminal state (completed / cancelled / replaced / generic
        // awaitingClaim) leaves the bottom bare; transactions aren't deletable
        // on the client, only the activity row.
        case (.paylink, .awaitingClaim): return .cancelReclaim
        case (_, .completed), (_, .awaitingClaim), (_, .cancelled), (_, .replaced):
            return .none
        case (_, .pending): return .none
        }
    }

    /// True when the sheet renders any bottom-area content that needs
    /// clearance from the floating tab bar — bottom action button,
    /// remediation buttons / spinner / terminal pill. Used to gate the
    /// ScrollView's bottom inset.
    private var hasBottomAreaContent: Bool {
        if hasPaylinkRefundContent { return true }
        if case .none = resolvedBottomAction {
            return detail.remediation != nil
        }
        return true
    }

    // MARK: - Remediation (Cancel)

    @ViewBuilder
    private var remediationSection: some View {
        if let r = detail.remediation {
            VStack(spacing: 12) {
                if let terminal = r.terminalKind {
                    TxRaceTerminalPill(
                        kind: terminal,
                        originalStillPending: r.originalStillPending
                    )
                } else if let phase = r.provingPhase, r.inFlight != nil {
                    inFlightStatusView(phase: phase, transitional: r.transitionalCopy)
                } else {
                    remediationButtons(state: r)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .sheet(isPresented: $showCancelSheet) {
                CancelConfirmSheet(
                    estimatedFee: r.cancelFeeEstimate,
                    // Pass flowKind so the sheet renders kind-aware copy.
                    flowKind: detail.flowKind,
                    onConfirm: {
                        showCancelSheet = false
                        onRequestRowCancel()
                    },
                    onClose: { showCancelSheet = false }
                )
                .modifier(RemediationSheetPresentationModifier(height: 420))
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
            }
            // Gate the eligibility microcopy
            // on the PRECISE eligibility (`r.canCancel` from the hook), not
            // the coarse visibility flag (`detail.canShowCancel`). The
            // button stays on the coarse flag per the activity-row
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
        // Kind-aware microcopy.
        guard detail.canShowCancel && r.canCancel else { return nil }
        switch detail.flowKind {
        case .send:
            return "You can cancel until your payment mines."
        case .withdraw:
            return "You can cancel until your withdrawal mines on L2."
        case .paylinkCreate:
            return "You can cancel until your paylink is created on L2."
        }
    }

    private func inFlightStatusView(
        phase: ProvingPhase,
        transitional: String?
    ) -> some View {
        let copy: String
        if let transitional, !transitional.isEmpty {
            copy = transitional
        } else {
            copy = phase == .preparing ? "Preparing cancellation…" : "Cancelling…"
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

    /// Creator-side refund affordance for a paylink-create row shown in
    /// activity history. Eligibility is computed React-side from cheap row
    /// fields and carried on `detail.paylink`. Distinct from the in-session
    /// `.cancelReclaim` bottom action (the success-sheet "Cancel & reclaim
    /// funds" right after create): here the row is terminal and the CTA reads
    /// "Reclaim funds" for both the grace and expired windows.
    @ViewBuilder
    private var paylinkRefundView: some View {
        if let p = detail.paylink {
            if p.refundEligible {
                DestructiveActionButton(
                    title: p.refundLabel ?? "Reclaim funds",
                    icon: "arrow.uturn.left.circle.fill",
                    identifier: "tx-detail-reclaim-funds",
                    action: onCancelReclaim
                )
            } else if let reason = p.refundDisabledReason {
                Text(reason)
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .accessibilityIdentifier("tx-detail-reclaim-disabled")
            }
        }
    }

    /// True when the paylink-refund affordance renders any bottom-area content.
    private var hasPaylinkRefundContent: Bool {
        guard let p = detail.paylink else { return false }
        return p.refundEligible || p.refundDisabledReason != nil
    }

    @ViewBuilder
    private var bottomActionView: some View {
        paylinkRefundView
        switch resolvedBottomAction {
        case .cancelReclaim:
            DestructiveActionButton(title: "Cancel & reclaim funds", identifier: "tx-detail-cancel-reclaim", action: onCancelReclaim)
        case .cancelRequest:
            DestructiveActionButton(title: "Cancel request", identifier: "tx-detail-cancel-request", action: onCancelRequest)
        case .acceptDecline:
            HStack(spacing: 12) {
                PrimaryGradientButton(title: "Decline", style: .dark, action: onDecline)
                PrimaryGradientButton(title: "Accept", action: onAccept)
            }
        case .viewOnEtherscan:
            if let url = detail.explorerUrl {
                PrimaryGradientButton(title: "View on etherscan", style: .dark) {
                    onOpenExplorer(url)
                }
                .accessibilityIdentifier("tx-detail-view-etherscan")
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

/// Presentation modifier for `CancelConfirmSheet`. Mirrors the
/// `ConfirmSheetPresentationModifier` pattern from the send-screen
/// ContactAmountFlow.
private struct RemediationSheetPresentationModifier: ViewModifier {
    let height: CGFloat

    func body(content: Content) -> some View {
        // System drag indicator is hidden — `CancelConfirmSheet` renders
        // its own `SheetDragHandle` (line 48). Previously both were shown
        // simultaneously, producing two stacked handles.
        if #available(iOS 16.4, *) {
            content
                .presentationDetents([.height(height)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(24)
                .presentationBackground(AppTheme.background)
        } else if #available(iOS 16.0, *) {
            content
                .presentationDetents([.height(height)])
                .presentationDragIndicator(.hidden)
        } else {
            content
        }
    }
}

// MARK: - Preview

#Preview("Completed Send") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-1",
            kind: .transferSent,
            counterparty: "Alice",
            amount: "$120.00",
            createdOn: "25-02-2026 20:54:26",
            transactionId: "0x8f…a3b1",
            state: .completed,
            steps: [
                ActivityTxStep(label: "Submitted", status: .done, trailing: "18:30:02"),
                ActivityTxStep(label: "Mining on L2", status: .done, trailing: "18:30:18"),
                ActivityTxStep(label: "Confirmed", status: .done, trailing: "18:30:41"),
                ActivityTxStep(label: "Completed", status: .done, trailing: "18:30:42"),
            ]
        ),
        onClose: { print("close") }
    )
}

#Preview("Pending Deposit") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-2",
            kind: .deposit,
            counterparty: "Bridge",
            amount: "$500.00",
            createdOn: "25-02-2026 20:54:26",
            transactionId: "Pending",
            state: .pending(progress: 0.4, timeRemaining: "3 minutes remaining..."),
            steps: [
                ActivityTxStep(label: "L1 confirmed", status: .done, trailing: "18:30:02"),
                ActivityTxStep(label: "Detected", status: .active),
                ActivityTxStep(label: "Swept", status: .upcoming),
                ActivityTxStep(label: "Claimed", status: .upcoming),
                ActivityTxStep(label: "Completed", status: .upcoming),
            ]
        ),
        onClose: { print("close") }
    )
}

#Preview("Paylink Awaiting Claim") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-3",
            kind: .paylink,
            counterparty: "Alice",
            amount: "$50.00",
            createdOn: "25-02-2026 20:54:26",
            transactionId: "0x8f…a3b1",
            state: .completed,
            steps: [],
            paylink: ActivityTxPaylinkInfo(
                claimURL: "claim.zk.money/TqJhPA29zWKU5",
                claimURLSuffix: "(...)",
                claimMethod: "X handle",
                claimableBy: "@michaelliot",
                createdAt: "25-02-2026 20:54:26",
                expirationStatus: "Expired · 16 Feb, 16:42",
                refundEligible: true,
                refundLabel: "Reclaim funds"
            )
        ),
        onClose: { print("close") },
        onCopyLink: { print("copy") },
        onShareLink: { print("share") },
        onCancelReclaim: { print("reclaim") }
    )
}

#Preview("Paylink Refund Disabled (claimed)") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-4",
            kind: .paylink,
            counterparty: "Alice",
            amount: "$50.00",
            createdOn: "25-02-2026 20:54:26",
            transactionId: "0x8f…a3b1",
            state: .completed,
            steps: [],
            paylink: ActivityTxPaylinkInfo(
                claimURL: "claim.zk.money/TqJhPA29zWKU5",
                claimURLSuffix: "(...)",
                claimMethod: "X handle",
                claimableBy: "@michaelliot",
                createdAt: "25-02-2026 20:54:26",
                expirationStatus: "Claimed",
                refundEligible: false,
                refundDisabledReason: "Already claimed"
            )
        ),
        onClose: { print("close") },
        onCopyLink: { print("copy") },
        onShareLink: { print("share") },
        onCancelReclaim: { print("reclaim") }
    )
}

#Preview("Contact hero - incoming request") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-req-1",
            kind: .incomingRequest,
            counterparty: "@cyphergirl",
            amount: "-$34.13",
            createdOn: "13 Feb 2026, 16:42",
            transactionId: "Pending",
            state: .pending(progress: 0.3, timeRemaining: "expires in 3 days"),
            steps: [],
            pendingStatus: "Pending, expires in 3 days",
            heroSubtitleOverride: "Cypher Girls is requesting",
            contact: PaymentContact(
                id: "cyphergirl",
                name: "Cypher Girls",
                tag: "@cyphergirl",
                address: nil,
                addressKind: "aztec-l2",
                provenance: nil,
                avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
            )
        ),
        onClose: { print("close") },
        onAccept: { print("accept") },
        onDecline: { print("decline") },
        onShowContact: { print("show_contact") }
    )
}

#Preview("Contact hero - sent") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-sent-1",
            kind: .transferSent,
            counterparty: "@alice",
            amount: "-$25.00",
            createdOn: "03 Feb 2026, 11:15",
            transactionId: "0x8f…a3b1",
            state: .completed,
            steps: [],
            heroSubtitleOverride: "Sent to Alice Anderson",
            contact: PaymentContact(
                id: "alice",
                name: "Alice Anderson",
                tag: "@alice",
                address: nil,
                addressKind: "aztec-l2",
                provenance: nil,
                avatarColors: [AppTheme.accentPink, AppTheme.accentGold]
            )
        ),
        onClose: { print("close") },
        onShowContact: { print("show_contact") }
    )
}
