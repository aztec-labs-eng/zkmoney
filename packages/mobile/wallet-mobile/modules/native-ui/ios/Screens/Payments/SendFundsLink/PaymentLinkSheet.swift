import SwiftUI

class PaymentLinkSheetViewModel: ObservableObject {
    @Published var visible: Bool = false
}

/// Bottom-sheet picker shown when the user taps "Payment Link" on the
/// NewPayment page. Two rows: "Send payment" (active) and "Request payment"
/// (disabled). Mirrors `AddContactSheetView`'s overlay pattern — backdrop +
/// `.transition(.move(edge: .bottom))` — so it appears over the underlying
/// page instead of being hosted inside the full-screen `SendFundsLink`
/// modal (which used to be the cause of the "empty page behind the sheet"
/// look).
struct PaymentLinkSheet: View {
    @ObservedObject var viewModel: PaymentLinkSheetViewModel

    var onDismiss: (() -> Void)?
    var onSendPayment: () -> Void = {}

    @State private var dragOffset: CGFloat = 0
    @State private var isDismissing: Bool = false

    private let dismissThreshold: CGFloat = 100
    private let dismissDuration: Double = 0.25

    var body: some View {
        // Always render the ZStack (collapses to zero size when empty) so
        // `.animation(value:)` + `.transition()` can wrap the visibility
        // change in a spring animation. The previous early-return pattern
        // (`if !visible { EmptyView() } else { body_ }` wrapped in `AnyView`)
        // erased view identity on the visibility flip — SwiftUI couldn't
        // animate the transition because the "before" and "after" views had
        // no shared identity to interpolate between.
        ZStack(alignment: .bottom) {
            if viewModel.visible {
                Color.black.opacity(0.6)
                    .ignoresSafeArea()
                    .onTapGesture {
                        guard !isDismissing else { return }
                        onDismiss?()
                    }
                    .transition(.opacity)

                sheet
                    .offset(y: dragOffset)
                    .transition(.move(edge: .bottom))
            }
        }
        // Spring animation for both open (slide-up + backdrop fade-in) and
        // dismiss (slide-down + backdrop fade-out). Keyed to `visible` so it
        // only fires when the binding flips, not on every drag-offset change.
        .animation(.spring(response: 0.35, dampingFraction: 0.88), value: viewModel.visible)
        // Reset drag state whenever the sheet re-opens. `@State` on the
        // outer view persists across visibility toggles (the parent stays
        // mounted), so without this, a drag-dismissed sheet would reopen
        // with `dragOffset` stuck at the off-screen height and
        // `isDismissing` stuck `true` (blocking backdrop taps).
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                dragOffset = 0
                isDismissing = false
            }
        }
    }

    private var sheet: some View {
        VStack(spacing: 0) {
            dragHandle

            VStack(spacing: 24) {
                titleBlock

                VStack(spacing: 8) {
                    sendOption
                    requestOption
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 4)
            .padding(.bottom, 48)
        }
        .background(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .fill(AppTheme.sheetSurface)
        )
        // Float above the bottom (rounded all corners, side + bottom margins).
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
        .colorScheme(.dark)
        .accessibilityIdentifier("paylink-intro-sheet")
    }

    private var dragHandle: some View {
        SheetDragHandle(opacity: 0.3)
            .padding(.top, 16)
            .padding(.bottom, 16)
            // Make the entire 36pt-wide handle row a draggable hit-target.
            // 4pt capsule alone is too thin to comfortably grab.
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
            .gesture(dragToDismiss)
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
            onDismiss?()
        }
    }

    private var titleBlock: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Payment link")
                .font(.appDisplay)
                .tracking(0.3)
                .foregroundStyle(AppTheme.titleTextGradient)
                .frame(maxWidth: .infinity, alignment: .leading)

            Text("Generate a link to send or request a specific amount to share with anyone")
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var sendOption: some View {
        Button(action: onSendPayment) {
            PaymentCard {
                ListRow(
                    title: "Send payment",
                    subtitle: "Create a link to send funds to anyone",
                    leading: {
                        MethodIcon {
                            Image(systemName: "arrow.up.right")
                                .font(.appCardTitle)
                                .foregroundColor(.white)
                        }
                    },
                    trailing: { ChevronRight() }
                )
            }
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier("paylink-intro-send")
    }

    private var requestOption: some View {
        PaymentCard {
            ListRow(
                title: "Request payment",
                subtitle: "Create a link to request funds to anyone",
                disabled: true,
                floatingTrailing: true,
                leading: { DimMethodIcon(systemName: "arrow.down.left", size: 18) },
                trailing: { ComingSoonPill() }
            )
        }
        .accessibilityIdentifier("paylink-intro-request-disabled")
    }
}

// MARK: - Preview

private func makePreviewPaymentLinkVM() -> PaymentLinkSheetViewModel {
    let vm = PaymentLinkSheetViewModel()
    vm.visible = true
    return vm
}

#Preview {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        PaymentLinkSheet(
            viewModel: makePreviewPaymentLinkVM(),
            onDismiss: { print("dismiss") },
            onSendPayment: { print("send_payment") }
        )
    }
}
