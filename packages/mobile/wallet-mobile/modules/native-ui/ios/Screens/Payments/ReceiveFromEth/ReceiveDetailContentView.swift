import SwiftUI

/// Host for the Receive-from-Ethereum received-transfer detail sheet. Mounted as
/// a full-screen overlay by the React flow on top of the (faded) amount screen;
/// draws the scrim + bottom-anchored `ReceiveDetailSheet` card with a slide-up
/// transition. Dismissed via the sheet's back button or a scrim tap (`onClose`).
struct ReceiveDetailContentView: View {
    @ObservedObject var viewModel: ReceiveDetailViewModel
    var onClose: (() -> Void)?

    var body: some View {
        ZStack {
            if viewModel.visible {
                Color.black.opacity(0.75)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture { onClose?() }

                VStack {
                    Spacer()
                    ReceiveDetailSheet(
                        status: viewModel.status,
                        statusRemaining: viewModel.statusRemaining,
                        amount: viewModel.amount,
                        fromAddress: viewModel.fromAddress,
                        dateText: viewModel.dateText,
                        feeText: viewModel.feeText,
                        estimatedTime: viewModel.estimatedTime,
                        currency: viewModel.currency,
                        networkName: viewModel.networkName,
                        onClose: { onClose?() }
                    )
                    .background(AppTheme.sheetSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                    .padding(.horizontal, 12)
                    .padding(.bottom, 12)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.25), value: viewModel.visible)
        .colorScheme(.dark)
    }
}

// MARK: - Preview

#Preview("In progress") {
    let vm = ReceiveDetailViewModel()
    vm.visible = true
    vm.status = "pending"
    vm.statusRemaining = "3 minutes..."
    vm.amount = "$100"
    vm.fromAddress = "0x4a88F2(...)0E3d6A9f"
    vm.dateText = "Today, 14:32"
    return ReceiveDetailContentView(viewModel: vm, onClose: {})
}

#Preview("Completed") {
    let vm = ReceiveDetailViewModel()
    vm.visible = true
    vm.status = "completed"
    vm.amount = "$100"
    vm.fromAddress = "0x4a88F2(...)0E3d6A9f"
    vm.dateText = "Today, 14:32"
    return ReceiveDetailContentView(viewModel: vm, onClose: {})
}
