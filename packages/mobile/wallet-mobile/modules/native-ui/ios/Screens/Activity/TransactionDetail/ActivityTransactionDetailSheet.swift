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

    @State private var dragOffset: CGFloat = 0
    @State private var isDismissing: Bool = false
    @State private var showQR: Bool = false

    private let dismissThreshold: CGFloat = 120
    private let dismissDuration: Double = 0.25

    var body: some View {
        ZStack {
            VStack(spacing: 0) {
                Capsule()
                    .fill(Color.white.opacity(0.3))
                    .frame(width: 36, height: 4)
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
                                .fill(Color.white.opacity(0.08))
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
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(Color(hex: "#BFC2D7"))

            Text(detail.amount)
                .font(.system(size: 50, weight: .semibold))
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
            case .completed, .awaitingClaim:
                ZStack {
                    Circle()
                        .fill(Color.white.opacity(0.03))
                        .shadow(color: .black.opacity(0.1), radius: 10.9, x: 0, y: 0)
                    Image(systemName: heroSystemIcon)
                        .font(.system(size: 36, weight: .semibold))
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
                .font(.system(size: 32, weight: .semibold))
                .foregroundColor(.white)
        }
        .frame(width: 80, height: 80)
    }

    @ViewBuilder
    private var heroPill: some View {
        switch (detail.kind, detail.state) {
        case (.incomingRequest, _):
            youOwePill
        case (_, .pending(let progress, let timeRemaining)):
            ActivityTxLoadingBar(progress: progress, timeRemaining: timeRemaining)
        case (_, .completed):
            successfulPill
        case (_, .awaitingClaim):
            awaitingClaimPill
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

    private var successfulPill: some View {
        HStack(spacing: 4) {
            Image(systemName: "checkmark.seal.fill")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#56E79D"))
            Text("Successful")
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(Color(hex: "#56E79D"))
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: 4)
                .fill(Color.white.opacity(0.1))
        )
    }

    private var awaitingClaimPill: some View {
        HStack(spacing: 4) {
            Image(systemName: "clock.fill")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#EED04E"))
            Text("Awaiting claim")
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(Color(hex: "#EED04E"))
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: 4)
                .fill(Color.white.opacity(0.1))
        )
    }

    private var youOwePill: some View {
        HStack(spacing: 4) {
            Image(systemName: "clock.fill")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#EED04E"))
            Text("You owe")
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(Color(hex: "#EED04E"))
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: 4)
                .fill(Color.white.opacity(0.1))
        )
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
            destructiveButton(title: "Delete transaction", action: onDelete, identifier: "tx-detail-delete")
        case .cancelReclaim:
            destructiveButton(title: "Cancel & reclaim funds", action: onCancelReclaim, identifier: "tx-detail-cancel-reclaim")
        case .cancelRequest:
            destructiveButton(title: "Cancel request", action: onCancelRequest, identifier: "tx-detail-cancel-request")
        case .acceptDecline:
            HStack(spacing: 12) {
                PrimaryGradientButton(title: "Decline", style: .dark, action: onDecline)
                PrimaryGradientButton(title: "Accept", action: onAccept)
            }
        case .none:
            EmptyView()
        }
    }

    private func destructiveButton(title: String, action: @escaping () -> Void, identifier: String) -> some View {
        Button(action: action) {
            HStack {
                Text(title)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(Color(hex: "#FE708B"))
                Spacer()
                Image(systemName: "trash.fill")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(Color(hex: "#FE708B"))
            }
            .padding(16)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color(hex: "#E6657E").opacity(0.1))
            )
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier(identifier)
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
                    .init(color: Color(hex: "#070707").opacity(0.0), location: 0.9),
                ]),
                center: UnitPoint(x: 0.5, y: 0.0),
                startRadius: 0,
                endRadius: 480
            )
        }
    }
}
