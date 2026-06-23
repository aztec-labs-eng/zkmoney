import SwiftUI

// MARK: - Onchain Transfer Sheet

struct OnchainTransferSheetWrapperView: View {
    @ObservedObject var viewModel: OnchainTransferSheetViewModel
    var onDismiss: (() -> Void)?
    var onDepositTap: (() -> Void)?
    var onWithdrawTap: (() -> Void)?

    @State private var scrimOpacity: Double = 0
    @State private var sheetOffset: CGFloat = UIScreen.main.bounds.height
    @State private var dragOffset: CGFloat = 0
    @State private var pendingDismissWork: DispatchWorkItem?

    var body: some View {
        ZStack {
            Color.black
                .opacity(scrimOpacity)
                .onTapGesture { animateDismiss() }

            VStack {
                Spacer()

                OnchainTransferSheetContentView(
                    onDepositTap: {
                        onDepositTap?()
                        animateDismiss()
                    },
                    onWithdrawTap: {
                        onWithdrawTap?()
                        animateDismiss()
                    }
                )
                .offset(y: sheetOffset + max(dragOffset, 0))
                .gesture(
                    DragGesture()
                        .onChanged { value in
                            if value.translation.height > 0 {
                                dragOffset = value.translation.height
                            }
                        }
                        .onEnded { value in
                            if value.translation.height > 100
                                || value.predictedEndTranslation.height > 200
                            {
                                animateDismiss()
                            } else {
                                withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(scrimOpacity > 0)
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                animateIn()
            } else if scrimOpacity > 0 {
                animateDismiss()
            }
        }
    }

    private func animateIn() {
        pendingDismissWork?.cancel()
        pendingDismissWork = nil

        withAnimation(.easeOut(duration: 0.3)) {
            scrimOpacity = 0.85
        }
        withAnimation(.spring(response: 0.45, dampingFraction: 0.92)) {
            sheetOffset = 0
        }
    }

    private func animateDismiss() {
        pendingDismissWork?.cancel()

        withAnimation(.easeIn(duration: 0.2)) {
            scrimOpacity = 0
        }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.95)) {
            sheetOffset = UIScreen.main.bounds.height
            dragOffset = 0
        }

        let work = DispatchWorkItem { [self] in
            onDismiss?()
        }
        pendingDismissWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }
}

private struct OnchainTransferSheetContentView: View {
    var onDepositTap: (() -> Void)?
    var onWithdrawTap: (() -> Void)?

    private var safeAreaBottom: CGFloat {
        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = windowScene.windows.first else { return 34 }
        return window.safeAreaInsets.bottom
    }

    var body: some View {
        SheetSurface {
            VStack(spacing: 0) {
                // Top spacer clears the floating drag handle (overlaid 8pt from top).
                Color.clear
                    .frame(height: 25)

                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 4) {
                        TitleGradientText(
                            text: "Onchain transfer",
                            font: .system(size: 32, weight: .semibold)
                        )

                        Text("Deposit or withdraw USDC to any wallet")
                            .font(.appBody)
                            .foregroundColor(AppTheme.secondaryText)
                            .lineLimit(nil)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, 4)
                    }

                    VStack(spacing: 8) {
                        Button(action: { onDepositTap?() }) {
                            transferRow(
                                title: "Deposit funds",
                                description: "Deposit or withdraw USDC to any wallet",
                                icon: DepositFundsIconShape()
                            )
                        }
                        .buttonStyle(ScaleButtonStyle())

                        Button(action: { onWithdrawTap?() }) {
                            transferRow(
                                title: "Withdraw funds",
                                description: "Deposit or withdraw USDC to any wallet",
                                icon: WithdrawFundsIconShape()
                            )
                        }
                        .buttonStyle(ScaleButtonStyle())
                    }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 32)
            }
        }
        // Float above the bottom (rounded all corners, side + bottom margins),
        // like the other sheets, rather than docking flush.
        .padding(.horizontal, 12)
        .padding(.bottom, safeAreaBottom + 12)
    }

    private func transferRow<Icon: Shape>(
        title: String,
        description: String,
        icon: Icon
    ) -> some View {
        PaymentCard {
            ListRow(
                title: title,
                subtitle: description,
                leading: {
                    OnchainTransferMethodIcon {
                        icon
                            .fill(Color.white)
                            .frame(width: 20, height: 20)
                    }
                },
                trailing: {
                    ChevronRight()
                }
            )
        }
    }
}

private struct OnchainTransferMethodIcon<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        ZStack { content() }
            .frame(width: 44, height: 44)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 8.6
            ))
    }
}

private struct DepositFundsIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 20
        let sy = rect.height / 20
        var p = Path()
        p.move(to: CGPoint(x: 3.333*sx, y: 15.833*sy))
        p.addLine(to: CGPoint(x: 16.667*sx, y: 15.833*sy))
        p.addLine(to: CGPoint(x: 16.667*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 18.333*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 18.333*sx, y: 16.667*sy))
        p.addCurve(to: CGPoint(x: 17.5*sx, y: 17.5*sy), control1: CGPoint(x: 18.333*sx, y: 17.127*sy), control2: CGPoint(x: 17.96*sx, y: 17.5*sy))
        p.addLine(to: CGPoint(x: 2.5*sx, y: 17.5*sy))
        p.addCurve(to: CGPoint(x: 1.667*sx, y: 16.667*sy), control1: CGPoint(x: 2.04*sx, y: 17.5*sy), control2: CGPoint(x: 1.667*sx, y: 17.127*sy))
        p.addLine(to: CGPoint(x: 1.667*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 3.333*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 3.333*sx, y: 15.833*sy))
        p.closeSubpath()
        p.move(to: CGPoint(x: 11.667*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 15.833*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 13.333*sy))
        p.addLine(to: CGPoint(x: 4.167*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 8.333*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 8.333*sx, y: 2.5*sy))
        p.addLine(to: CGPoint(x: 11.667*sx, y: 2.5*sy))
        p.addLine(to: CGPoint(x: 11.667*sx, y: 7.5*sy))
        p.closeSubpath()
        return p
    }
}

private struct WithdrawFundsIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 20
        let sy = rect.height / 20
        var p = Path()
        p.move(to: CGPoint(x: 3.333*sx, y: 15.833*sy))
        p.addLine(to: CGPoint(x: 16.667*sx, y: 15.833*sy))
        p.addLine(to: CGPoint(x: 16.667*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 18.333*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 18.333*sx, y: 16.667*sy))
        p.addCurve(to: CGPoint(x: 17.5*sx, y: 17.5*sy), control1: CGPoint(x: 18.333*sx, y: 17.127*sy), control2: CGPoint(x: 17.96*sx, y: 17.5*sy))
        p.addLine(to: CGPoint(x: 2.5*sx, y: 17.5*sy))
        p.addCurve(to: CGPoint(x: 1.667*sx, y: 16.667*sy), control1: CGPoint(x: 2.04*sx, y: 17.5*sy), control2: CGPoint(x: 1.667*sx, y: 17.127*sy))
        p.addLine(to: CGPoint(x: 1.667*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 3.333*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 3.333*sx, y: 15.833*sy))
        p.closeSubpath()
        p.move(to: CGPoint(x: 11.667*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 11.667*sx, y: 12.5*sy))
        p.addLine(to: CGPoint(x: 8.333*sx, y: 12.5*sy))
        p.addLine(to: CGPoint(x: 8.333*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 4.167*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 1.667*sy))
        p.addLine(to: CGPoint(x: 15.833*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 11.667*sx, y: 7.5*sy))
        p.closeSubpath()
        return p
    }
}

// MARK: - Preview

private struct OnchainTransferSheetPreviewHost: View {
    @StateObject private var vm = OnchainTransferSheetViewModel()

    var body: some View {
        ZStack {
            AppTheme.backgroundGradient.ignoresSafeArea()
            OnchainTransferSheetWrapperView(
                viewModel: vm,
                onDismiss: { print("dismiss") },
                onDepositTap: { print("deposit") },
                onWithdrawTap: { print("withdraw") }
            )
        }
        .onAppear { vm.visible = true }
    }
}

#Preview("Visible") {
    OnchainTransferSheetPreviewHost()
}
