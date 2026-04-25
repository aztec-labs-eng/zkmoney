import SwiftUI

struct ActivityTransactionDetailSheet: View {
    let detail: ActivityTxDetail
    var onClose: () -> Void = {}
    var onDelete: () -> Void = {}

    @State private var dragOffset: CGFloat = 0
    @State private var isDismissing: Bool = false

    private let dismissThreshold: CGFloat = 120
    private let dismissDuration: Double = 0.25

    var body: some View {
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
                    ActivityTxInfoTable(
                        createdOn: detail.createdOn,
                        transactionId: detail.transactionId
                    )
                    if !detail.steps.isEmpty {
                        ActivityTxPaymentTracking(steps: detail.steps)
                    }
                    if case .completed = detail.state {
                        deleteButton
                    }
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
        .colorScheme(.dark)
    }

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

            switch detail.state {
            case .pending(let progress, let timeRemaining):
                ActivityTxLoadingBar(progress: progress, timeRemaining: timeRemaining)
            case .completed:
                successfulPill
            }
        }
    }

    @ViewBuilder
    private var heroIcon: some View {
        switch detail.state {
        case .pending(let progress, _):
            ActivityTxProgressRing(progress: progress, icon: heroSystemIcon)
                .frame(width: 80, height: 80)
        case .completed:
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

    private var heroSystemIcon: String {
        switch detail.kind {
        case .deposit: return "arrow.down.to.line"
        case .withdrawal: return "arrow.up.to.line"
        case .transferSent: return "arrowshape.turn.up.right.fill"
        case .transferReceived: return "arrowshape.turn.up.left.fill"
        }
    }

    private var heroStatusLabel: String {
        switch (detail.kind, detail.state) {
        case (_, .completed):
            switch detail.kind {
            case .deposit: return "Deposited"
            case .withdrawal: return "Withdrawn"
            case .transferSent: return "Sent"
            case .transferReceived: return "Received"
            }
        case (.deposit, _): return "Depositing..."
        case (.withdrawal, _): return "Withdrawing..."
        case (.transferSent, _): return "Sending..."
        case (.transferReceived, _): return "Receiving..."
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

    private var deleteButton: some View {
        Button(action: onDelete) {
            HStack {
                Text("Delete transaction")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(Color(hex: "#E6657E"))
                Spacer()
                Image(systemName: "trash")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(Color(hex: "#E6657E"))
            }
            .padding(16)
            .background(
                RoundedRectangle(cornerRadius: 8)
                    .fill(Color(hex: "#E6657E").opacity(0.1))
            )
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier("tx-detail-delete")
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
