import SwiftUI

/// Transaction-detail sheet opened from the Activity list. Unified onto the same
/// detail layout as `ContactChatDetailSheet` / `WithdrawFunds.detailSheet`
/// (frames 7585-9703 pending / 7585-9891 completed): a top-left close button, a
/// status pill, the signless amount, a gradient-bordered identity card, a
/// hairline Date/Fees/Status card, a Token/Network card (bridge kinds), and a
/// bottom destructive action. Kind- and status-driven.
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
    /// User tapped the identity card. React closes the tx-detail sheet and
    /// navigates to the contact's chat in the payments tab
    /// (`?openContactId=<id>`). Only fires when `detail.contact != nil`.
    var onShowContact: () -> Void = {}

    // Xcode Previews snapshot before the `onAppear` slide-in settles, so start
    // in the presented state there (no effect on the device/app build, where
    // the env var is unset and the sheet animates in normally).
    private static var isPreview: Bool {
        ProcessInfo.processInfo.environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1"
    }

    @State private var scrimOpacity: Double = ActivityTransactionDetailSheet.isPreview ? 0.85 : 0
    @State private var sheetOffset: CGFloat = ActivityTransactionDetailSheet.isPreview ? 0 : UIScreen.main.bounds.height
    @State private var dragOffset: CGFloat = 0
    @State private var isDismissing: Bool = false
    @State private var showCancelSheet: Bool = false
    // Guards the one-shot auto-present of the cancel confirmation so live
    // detail re-renders don't re-open it after the user dismisses.
    @State private var didAutoPresentCancel: Bool = false

    private var safeAreaBottom: CGFloat {
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = scene.windows.first else { return 34 }
        return window.safeAreaInsets.bottom
    }

    var body: some View {
        ZStack {
            // Scrim dims the activity list behind the floating sheet.
            Color(hex: "#030303")
                .opacity(scrimOpacity)
                .ignoresSafeArea()
                .onTapGesture { animateDismiss() }

            VStack(spacing: 0) {
                Spacer(minLength: 0)
                card
                    .padding(.horizontal, 12)
                    .padding(.bottom, safeAreaBottom + 12)
                    .offset(y: sheetOffset + max(dragOffset, 0))
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(scrimOpacity > 0)
        .colorScheme(.dark)
        .onAppear {
            animateIn()
            // Card-level Cancel opens the sheet with the confirmation already
            // up. Only fires when the row carries remediation state (the
            // confirm sheet lives in `remediationSection`).
            if detail.autoPresentCancel, detail.remediation != nil, !didAutoPresentCancel {
                didAutoPresentCancel = true
                showCancelSheet = true
            }
        }
    }

    /// The floating sheet card. `SheetSurface` supplies the #212121 platter, 24pt
    /// corner clip, drop shadow, and the floating drag handle; the shared
    /// `ScrollableSheetBody` caps + scrolls the content, coordinates the
    /// scroll ↔ drag-to-dismiss handoff, and draws the scroll-triggered blur
    /// under the hovering close button.
    private var card: some View {
        SheetSurface {
            ScrollableSheetBody(
                dragOffset: $dragOffset,
                isDismissing: isDismissing,
                onDismiss: animateDismiss,
                topAccessory: {
                    ZStack {
                        HStack {
                            GlassCircleButton(action: animateDismiss, accessibilityLabel: "Back") {
                                BackArrowShape()
                                    .fill(Color.white)
                                    .frame(width: 13, height: 11.25)
                            }
                            Spacer()
                        }
                        // Paylink history detail carries a centered title
                        // ("Sent via link", Figma 8233-7531); other kinds keep
                        // the title-less unified header.
                        if let title = headerTitle {
                            Text(title)
                                .font(.scaledSen(20, weight: .bold, relativeTo: .title3))
                                .foregroundColor(.white)
                        }
                    }
                    // Clears SheetSurface's floating drag handle (overlaid 8pt from top).
                    .padding(.horizontal, 24)
                    .padding(.top, 16)
                }
            ) {
                cardContent
            }
        }
    }

    private var cardContent: some View {
        VStack(spacing: 16) {
            // Status pill + signless amount.
            VStack(spacing: 12) {
                detailPill
                Text(displayAmount)
                    .font(.scaledSen(50, weight: .semibold, relativeTo: .largeTitle))
                    .foregroundColor(.white)
                    .strikethrough(isAmountStruckThrough, color: .white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }

            if let label = identityCardLabel, !identityValue.isEmpty {
                identityCard(label: label)
            }

            // Paylink share: underlined link + Copy/Share buttons (Figma 8233-7531).
            if let paylink = detail.paylink {
                ActivityTxPaylinkShareSection(
                    claimURL: paylink.claimURL,
                    claimURLSuffix: paylink.claimURLSuffix,
                    onCopy: onCopyLink,
                    onShare: onShareLink
                )
            }

            detailCard

            if isBridgeKind {
                tokenNetworkCard
            }

            if !detail.legs.isEmpty {
                legsSection
            }

            remediationSection

            bottomActionView
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
    }

    // MARK: - Present / dismiss

    private func animateIn() {
        withAnimation(.easeOut(duration: 0.3)) { scrimOpacity = 0.85 }
        withAnimation(.spring(response: 0.45, dampingFraction: 0.92)) { sheetOffset = 0 }
    }

    private func animateDismiss() {
        guard !isDismissing else { return }
        isDismissing = true
        withAnimation(.easeIn(duration: 0.2)) { scrimOpacity = 0 }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.95)) {
            sheetOffset = UIScreen.main.bounds.height
            dragOffset = 0
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { onClose() }
    }

    // MARK: - Status (unified)

    private enum DetailStatus { case pending, completed, awaitingClaim, failed, cancelled, replaced }

    /// Prefer the explicit `highLevelStatus` (derived React-side from
    /// `detailedStatus` + race terminal); fall back to the `state`-based mapping
    /// for legacy rows (deposits, withdrawals, persisted transfers).
    private var effectiveStatus: DetailStatus {
        if let hl = detail.highLevelStatus {
            switch hl {
            case .pending: return .pending
            case .successful: return .completed
            case .failed: return .failed
            case .cancelled: return .cancelled
            case .replaced: return .replaced
            }
        }
        switch detail.state {
        case .pending: return .pending
        case .completed: return .completed
        case .awaitingClaim: return .awaitingClaim
        case .cancelled: return .cancelled
        case .replaced: return .replaced
        }
    }

    private var isPendingState: Bool {
        if case .pending = detail.state { return true }
        return false
    }

    private var isBridgeKind: Bool {
        detail.kind == .deposit || detail.kind == .withdrawal
    }

    /// Centered header title. Only the paylink history detail uses one
    /// ("Sent via link", Figma 8233-7531); the other unified kinds stay
    /// title-less.
    private var headerTitle: String? {
        detail.kind == .paylink ? "Sent via link" : detail.kind == .paidRequestLink ? "Request link" : nil
    }

    // MARK: - Amount

    /// Signless — direction is carried by the status pill (matching the unified
    /// detail design). Struck through for terminal-negative states.
    private var displayAmount: String {
        detail.amount
            .replacingOccurrences(of: "-", with: "")
            .replacingOccurrences(of: "+", with: "")
    }

    private var isAmountStruckThrough: Bool {
        effectiveStatus == .failed || effectiveStatus == .cancelled
    }

    // MARK: - Status pill

    @ViewBuilder
    private var detailPill: some View {
        let pink = effectiveStatus == .failed || effectiveStatus == .cancelled
        switch detail.kind {
        case .transferSent, .withdrawal:
            arrowPill(label: "Sent", mirrored: false, pink: pink)
        case .transferReceived, .deposit:
            arrowPill(label: "Received", mirrored: true, pink: pink)
        case .paylink:
            // Outgoing "Sent via link" escrow — same "Sent ↗" pill as a transfer
            // (Figma 8233-7531), not the old "Payment link" 🔗 chip.
            arrowPill(label: "Sent", mirrored: false, pink: pink)
        case .incomingRequest:
            LiquidGlassPill(
                label: "Requested",
                icon: "",
                customIcon: AnyView(
                    Image(systemName: "clock.fill")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(AppTheme.accentGold)
                ),
                foreground: AppTheme.accentGold,
                fallbackFill: AppTheme.accentGold.opacity(0.03)
            )
        case .paidRequestLink:
            LiquidGlassPill(
                label: "Paid",
                icon: "",
                customIcon: AnyView(
                    Image(systemName: "checkmark.seal.fill")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(AppTheme.accentGreen)
                ),
                foreground: AppTheme.accentGreen,
                fallbackFill: AppTheme.accentGreen.opacity(0.03)
            )
        }
    }

    /// "Sent ↗" / "Received ↙" — white normally, pink on a cancelled/failed tx.
    private func arrowPill(label: String, mirrored: Bool, pink: Bool) -> some View {
        LiquidGlassPill(
            label: label,
            icon: "",
            customIcon: AnyView(
                ShareForwardFillIconShape()
                    .fill(pink ? AppTheme.accentPink : Color.white)
                    .frame(width: 12, height: 12)
                    .scaleEffect(x: mirrored ? -1 : 1, y: 1)
            ),
            foreground: pink ? AppTheme.accentPink : .white,
            fallbackFill: pink ? AppTheme.accentPink.opacity(0.03) : Color.white.opacity(0.03)
        )
    }

    // MARK: - Identity card

    /// "Send to" / "Receive from" / "Request from" — gradient-bordered card.
    /// Omitted for paylinks (the From row + share section carry the identity).
    private var identityCardLabel: String? {
        switch detail.kind {
        case .transferSent, .withdrawal: return "Send to"
        case .transferReceived, .deposit: return "Receive from"
        case .incomingRequest: return "Request from"
        case .paidRequestLink: return "Paid by"
        case .paylink: return nil
        }
    }

    private var identityValue: String {
        // For a labelled L1 wallet (deposit/withdrawal counterparty) show the
        // saved label, not the raw address `displayHandle` returns for L1.
        // L2 contacts keep their `@handle`; with no resolved contact, fall back
        // to the record-derived counterparty.
        if let contact = detail.contact {
            return contact.hasUserLabel ? contact.name : contact.displayHandle
        }
        return detail.counterparty
    }

    @ViewBuilder
    private func identityCard(label: String) -> some View {
        let row = HStack(spacing: 8) {
            Text(label)
                .font(.scaledSen(14, weight: .bold))
                .foregroundColor(AppTheme.primaryText)
            Spacer(minLength: 8)
            Text(identityValue)
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(24)
        .background(gradientBorderCardBackground)

        if detail.contact != nil {
            Button(action: onShowContact) { row }
                .buttonStyle(.plain)
                .accessibilityLabel("Open \(detail.counterparty)'s chat")
        } else {
            row
        }
    }

    // MARK: - Details card

    private var detailCard: some View {
        VStack(spacing: 20) {
            detailRows
            Divider().background(Color.white.opacity(0.1))
            statusRow
        }
        .padding(24)
        .background(hairlineCardBackground)
    }

    @ViewBuilder
    private var detailRows: some View {
        if let paylink = detail.paylink {
            // Figma 8233-7531: Date / Amount / Validation. (Note + Expiry
            // duration are omitted — they aren't persisted on the paylink row.)
            detailRow("Date", detail.createdOn)
            detailRow("Amount", displayAmount)
            if !paylink.claimableBy.isEmpty {
                detailRow("Validation", paylink.claimableBy)
            }
        } else if let override = detail.infoRowsOverride {
            ForEach(override) { row in
                explorerLinkRow(row.label, row.value, url: row.url)
            }
        } else {
            detailRow("Date", detail.createdOn)
            detailRow("Fees", "Free")
            if isBridgeKind && isPendingState {
                detailRow("Estimated time", "~15 minutes")
            }
            if showsTransactionIdRow {
                explorerLinkRow("Transaction ID", detail.transactionId, url: detail.explorerUrl)
            }
            cancelledByRow
        }
    }

    private var showsTransactionIdRow: Bool {
        !detail.transactionId.isEmpty && detail.transactionId != "Pending"
    }

    /// "Cancelled by Tx ID" row when the row's cancel race terminalized as
    /// `mined-as-replacement` (the cancel tx that won the race).
    @ViewBuilder
    private var cancelledByRow: some View {
        if let r = detail.remediation,
           let terminal = r.terminalKind,
           case .minedAsReplacement = terminal,
           let hash = r.replacementTxHash, !hash.isEmpty
        {
            detailRow("Cancelled by Tx ID", shortenedTxId(hash))
        }
    }

    private func detailRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label)
                .font(.scaledSen(14, weight: .regular))
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            Text(value)
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(AppTheme.primaryText)
        }
    }

    /// Detail row whose value opens a block-explorer page (Aztec Scan for L2
    /// hashes, Etherscan for L1). Without a URL it renders as a plain row —
    /// no share glyph — so the value doesn't advertise a dead tap target.
    private func explorerLinkRow(_ label: String, _ value: String, url: String?) -> some View {
        HStack {
            Text(label)
                .font(.scaledSen(14, weight: .regular))
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            if let url {
                Button(action: { onOpenExplorer(url) }) {
                    HStack(spacing: 8) {
                        Text(value)
                            .font(.scaledSen(14, weight: .semibold))
                            .foregroundColor(AppTheme.primaryText)
                        ShareBoxLineIconShape()
                            .fill(AppTheme.secondaryText)
                            .frame(width: 16, height: 16)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(label): \(value). Opens block explorer")
            } else {
                Text(value)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)
            }
        }
    }

    @ViewBuilder
    private var statusRow: some View {
        HStack {
            Text("Status")
                .font(.scaledSen(14, weight: .regular))
                .foregroundColor(AppTheme.secondaryText)
            Spacer()
            statusBadge
        }
    }

    @ViewBuilder
    private var statusBadge: some View {
        // A paylink walks Pending (create tx mining) → Unclaimed (mined,
        // awaiting a claim) → settled. Surface the claim lifecycle only once the
        // create tx has succeeded (gold "Unclaimed" dot per Figma 8233-7531);
        // mining / failed / cancelled create-tx states fall through to the
        // generic badge.
        if detail.kind == .paylink, let paylink = detail.paylink, effectiveStatus == .completed {
            paylinkStatusBadge(paylink.expirationStatus)
        } else {
            genericStatusBadge
        }
    }

    /// Maps the paylink lifecycle string to its colored-dot badge.
    @ViewBuilder
    private func paylinkStatusBadge(_ status: String) -> some View {
        let (color, label): (Color, String) = {
            switch status {
            case "Claimed": return (AppTheme.accentGreen, "Claimed")
            case "Refunded": return (AppTheme.accentPink, "Refunded")
            case "Expired": return (AppTheme.accentPink, "Expired")
            default: return (AppTheme.accentGold, "Unclaimed")
            }
        }()
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(label)
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(color)
        }
    }

    @ViewBuilder
    private var genericStatusBadge: some View {
        switch effectiveStatus {
        case .pending:
            HStack(spacing: 6) {
                RotatingSpinnerIcon(size: 8, color: AppTheme.accentGold)
                Text(pendingStatusText)
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.accentGold)
            }
        case .completed, .replaced:
            HStack(spacing: 6) {
                Circle().fill(AppTheme.accentGreen).frame(width: 8, height: 8)
                Text(effectiveStatus == .replaced ? "Replaced" : "Completed")
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.accentGreen)
            }
        case .awaitingClaim:
            HStack(spacing: 6) {
                Circle().fill(AppTheme.accentGold).frame(width: 8, height: 8)
                Text("Unclaimed")
                    .font(.scaledSen(14, weight: .semibold))
                    .foregroundColor(AppTheme.accentGold)
            }
        case .failed:
            statusXmark(label: "Failed")
        case .cancelled:
            statusXmark(label: "Cancelled")
        }
    }

    private func statusXmark(label: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "xmark")
                .font(.system(size: 10, weight: .bold))
                .foregroundColor(AppTheme.accentPink)
            Text(label)
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(AppTheme.accentPink)
        }
    }

    private var pendingStatusText: String {
        if let ps = detail.pendingStatus, !ps.isEmpty { return ps }
        if case .pending(_, let remaining) = detail.state, !remaining.isEmpty {
            return remaining
        }
        return "Pending"
    }

    // MARK: - Token / Network (bridge kinds)

    private var tokenNetworkCard: some View {
        VStack(spacing: 20) {
            HStack {
                Text("Token")
                    .font(.scaledSen(14, weight: .regular))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
                HStack(spacing: 6) {
                    Image("bold-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                    Text("BOLD")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
            HStack {
                Text("Network")
                    .font(.scaledSen(14, weight: .regular))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
                HStack(spacing: 6) {
                    Image("eth-network-icon", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                    Text("Ethereum")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.primaryText)
                }
            }
        }
        .padding(24)
        .background(hairlineCardBackground)
    }

    // MARK: - Card backgrounds

    private var hairlineCardBackground: some View {
        RoundedRectangle(cornerRadius: 16)
            .fill(Color.white.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .stroke(Color.white.opacity(0.1), lineWidth: 1)
            )
    }

    private var gradientBorderCardBackground: some View {
        RoundedRectangle(cornerRadius: 16)
            .fill(Color.white.opacity(0.05))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1)
            )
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
                label: "Unclaimed",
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

    /// True when the sheet renders any bottom-area content that needs clearance
    /// from the floating tab bar — bottom action button, remediation buttons /
    /// spinner / terminal pill. Used to gate the ScrollView's bottom inset.
    private var hasBottomAreaContent: Bool {
        if hasPaylinkRefundContent { return true }
        if case .none = resolvedBottomAction {
            return detail.remediation != nil
        }
        return true
    }

    @ViewBuilder
    private var bottomActionView: some View {
        paylinkRefundView
        switch resolvedBottomAction {
        case .cancelReclaim:
            destructiveCapsuleButton("Cancel link", identifier: "tx-detail-cancel-reclaim", action: onCancelReclaim)
        case .cancelRequest:
            destructiveCapsuleButton("Cancel request", identifier: "tx-detail-cancel-request", action: onCancelRequest)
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
                .appSheetPresentation(detentHeight: 420)
            }
        }
    }

    private func remediationButtons(state r: RowRemediationState) -> some View {
        VStack(alignment: .center, spacing: 8) {
            if detail.canShowCancel {
                destructiveCapsuleButton("Cancel transaction", identifier: "activity-row-cancel") {
                    showCancelSheet = true
                }
            }
            // Gate the eligibility microcopy on the PRECISE eligibility
            // (`r.canCancel` from the hook), not the coarse visibility flag —
            // the button stays on the coarse flag for a continuous affordance,
            // but the microcopy must reflect actual actionability.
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
                destructiveCapsuleButton(
                    p.refundLabel ?? "Reclaim funds",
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

    /// Centered destructive capsule (accent-pink 5% fill, white 10% hairline) —
    /// matches the unified detail design (frame 7585-9703).
    private func destructiveCapsuleButton(
        _ label: String,
        identifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(label)
                .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                .foregroundColor(AppTheme.accentPink)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(
                    Capsule()
                        .fill(AppTheme.accentPink.opacity(0.05))
                        .overlay(
                            Capsule()
                                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                        )
                )
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier(identifier)
    }

    private func shortenedTxId(_ hash: String) -> String {
        guard hash.count > 12 else { return hash }
        let prefix = hash.prefix(6)
        let suffix = hash.suffix(4)
        return "\(prefix)…\(suffix)"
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
            steps: [],
            explorerUrl: "https://aztecscan.xyz/tx-effects/0x8fa3b1"
        ),
        onClose: { print("close") },
        onOpenExplorer: { print("explorer:", $0) }
    )
}

#Preview("Tall (scrolls)") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-tall",
            kind: .transferSent,
            counterparty: "@alice",
            amount: "$25.00",
            createdOn: "03 Feb 2026, 11:15",
            transactionId: "0x8f…a3b1",
            state: .completed,
            steps: [],
            infoRowsOverride: (1...16).map {
                ActivityTxInfoRow(label: "Detail row \($0)", value: "Value \($0)")
            }
        ),
        onClose: { print("close") }
    )
}

#Preview("Pending Withdrawal") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-w",
            kind: .withdrawal,
            counterparty: "0x4a88F2...0E3d6A9f",
            amount: "$100",
            createdOn: "Today, 14:32",
            transactionId: "Pending",
            state: .pending(progress: 0.4, timeRemaining: "3 minutes..."),
            steps: []
        ),
        onClose: { print("close") },
        onOpenExplorer: { _ in print("explorer") }
    )
}

#Preview("Completed Withdrawal") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-w2",
            kind: .withdrawal,
            counterparty: "My cold wallet",
            amount: "$100",
            createdOn: "Today, 14:32",
            transactionId: "0x8f…a3b1",
            state: .completed,
            steps: [],
            // Labelled L1 wallet — the identity card shows the saved label,
            // not the raw address `displayHandle` returns for L1.
            contact: PaymentContact(
                id: "l1:rainbow:0x4a88",
                name: "My cold wallet",
                tag: "0x4a88...6A9f",
                address: "0x4a88F2c1b3D6789012345678901234567890E3d6",
                addressKind: "ethereum-l1",
                provenance: "saved-recipient",
                avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
            )
        ),
        onClose: { print("close") },
        onOpenExplorer: { _ in print("explorer") }
    )
}

#Preview("Paylink Awaiting Claim") {
    // View-only as shipped — the "Cancel link" bottom action is held (the
    // escrow can't reclaim an active link); the gold "Pending" status comes
    // from the paylink lifecycle (`expirationStatus`), not the tx state.
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-3",
            kind: .paylink,
            counterparty: "Alice",
            amount: "-$10.00",
            createdOn: "Today, 14:32",
            transactionId: "0x8f…a3b1",
            state: .completed,
            steps: [],
            paylink: ActivityTxPaylinkInfo(
                claimURL: "paylink.zk.money/claim#Kx9mBqR2vT",
                claimURLSuffix: "(...)",
                claimMethod: "Email",
                claimableBy: "maria@zkpassport.id",
                createdAt: "Today, 14:32",
                expirationStatus: "Unclaimed"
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
                claimURL: "paylink.zk.money/claim#TqJhPA29zWKU5",
                claimURLSuffix: "(...)",
                claimMethod: "Email address",
                claimableBy: "alice@example.com",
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

#Preview("Incoming request") {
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
            contact: PaymentContact(
                id: "cyphergirl",
                name: "Cypher Girls",
                tag: "@cyphergirl",
                address: nil,
                addressKind: "aztec-l2",
                provenance: nil,
                avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
            ),
            bottomAction: .acceptDecline
        ),
        onClose: { print("close") },
        onAccept: { print("accept") },
        onDecline: { print("decline") },
        onShowContact: { print("show_contact") }
    )
}

#Preview("Sent — contact") {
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

#Preview("Paid request link") {
    ActivityTransactionDetailSheet(
        detail: ActivityTxDetail(
            id: "tx-paid-link-1",
            kind: .paidRequestLink,
            counterparty: "@bob",
            amount: "+$25.00",
            createdOn: "13 Feb 2026, 16:42",
            transactionId: "0x8f…a3b1",
            state: .completed,
            steps: [],
            contact: PaymentContact(
                id: "bob",
                name: "Bob",
                tag: "@bob",
                address: nil,
                addressKind: "aztec-l2",
                provenance: nil,
                avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
            )
        ),
        onClose: { print("close") },
        onShowContact: { print("show_contact") }
    )
}
