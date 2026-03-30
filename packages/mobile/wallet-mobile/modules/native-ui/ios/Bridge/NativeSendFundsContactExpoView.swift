import ExpoModulesCore
import SwiftUI

class SendFundsContactViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var contactName: String = ""
    @Published var contactTag: String = ""
    @Published var step: String = "amount"
    @Published var displayAmount: String = ""
    @Published var fee: String = ""
    @Published var errorMessage: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
}

public final class NativeSendFundsContactExpoView: ExpoView {
    private var hostingController: UIHostingController<SendFundsContactContentView>?
    let viewModel = SendFundsContactViewModel()

    let onBack = EventDispatcher()
    let onAmountEntered = EventDispatcher()
    let onConfirmTap = EventDispatcher()
    let onDone = EventDispatcher()
    let onRetry = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = SendFundsContactContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onAmountEntered: { [weak self] amount in self?.onAmountEntered(["amount": amount]) },
                onConfirmTap: { [weak self] in self?.onConfirmTap() },
                onDone: { [weak self] in self?.onDone() },
                onRetry: { [weak self] in self?.onRetry() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            hc.view.isUserInteractionEnabled = true
            addSubview(hc.view)
            hc.view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                hc.view.topAnchor.constraint(equalTo: topAnchor),
                hc.view.bottomAnchor.constraint(equalTo: bottomAnchor),
                hc.view.leadingAnchor.constraint(equalTo: leadingAnchor),
                hc.view.trailingAnchor.constraint(equalTo: trailingAnchor),
            ])
            hostingController = hc

            if let parentVC = self.parentViewController {
                parentVC.addChild(hc)
                hc.didMove(toParent: parentVC)
            }
        }
    }
}
