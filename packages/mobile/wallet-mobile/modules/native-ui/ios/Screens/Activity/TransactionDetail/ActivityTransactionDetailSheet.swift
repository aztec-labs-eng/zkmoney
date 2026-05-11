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
    var onOpenExplorer: (String) -> Void = { _ in }

    @State private var dragOffset: CGFloat = 0
    @State private var isDismissing: Bool = false
    @State private var showQR: Bool = false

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

                        bottomActionView
                    }
                    .padding(.bottom, 32)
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
                .foregroundColor(heroAmountColor)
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
            case .completed, .awaitingClaim:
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
            ActivityTxInfoTable(
                createdOn: detail.createdOn,
                transactionId: detail.transactionId
            )
        }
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

    // MARK: - Bottom action

    private var resolvedBottomAction: ActivityTxBottomAction {
        if let action = detail.bottomAction { return action }
        switch (detail.kind, detail.state) {
        case (.paylink, .awaitingClaim): return .cancelReclaim
        case (_, .completed), (_, .awaitingClaim): return .delete
        case (_, .pending): return .none
        }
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
        onClose: { print("close") },
        onDelete: { print("delete") }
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
            state: .awaitingClaim,
            steps: [],
            paylink: ActivityTxPaylinkInfo(
                claimURL: "claim.zk.money/TqJhPA29zWKU5",
                claimURLSuffix: "(...)",
                claimMethod: "X handle",
                claimableBy: "@michaelliot",
                createdAt: "25-02-2026 20:54:26",
                expirationStatus: "Expires in 3 days · 16 Feb, 16:42"
            )
        ),
        onClose: { print("close") },
        onCopyLink: { print("copy") },
        onShareLink: { print("share") },
        onCancelReclaim: { print("cancel_reclaim") }
    )
}
