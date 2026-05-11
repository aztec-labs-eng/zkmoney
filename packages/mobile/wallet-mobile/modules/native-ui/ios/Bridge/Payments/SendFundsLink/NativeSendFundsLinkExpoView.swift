import ExpoModulesCore
import SwiftUI

class SendFundsLinkViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var step: String = "amount"
    @Published var amount: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    @Published var paylinkUrl: String = ""
    @Published var createdTimestamp: String = ""
    @Published var errorMessage: String = ""

    /// Sender identity for the From card on the `amount` step.
    @Published var senderName: String = ""
    @Published var senderHandle: String = ""
    @Published var balance: Double = 0

    /// Internal state — the draft built by `PaymentLinkAmountView` and
    /// consumed by the `confirm` step. Not exposed via the bridge; lives
    /// purely in Swift between the amount and confirm transitions.
    @Published var pendingDraft: PaymentLinkDraft? = nil

    /// Paylink-success detail bundle delivered from TS for the `success` step.
    /// Set **before** transitioning to `step = "success"`.
    @Published var successDetail: PaylinkSuccessDetail? = nil
}

public final class NativeSendFundsLinkExpoView: ExpoView {
    private var hostingController: UIHostingController<SendFundsLinkContentView>?
    let viewModel = SendFundsLinkViewModel()

    let onBack = EventDispatcher()
    let onSendTap = EventDispatcher()
    let onCopyLink = EventDispatcher()
    let onShareLink = EventDispatcher()
    let onCancelPaylink = EventDispatcher()
    let onRefundCancel = EventDispatcher()
    let onDone = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = SendFundsLinkContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onSendTap: { [weak self] amount, expirationDays, protectionEnabled, validationType, validationValue in
                    self?.onSendTap([
                        "amount": amount,
                        "expirationDays": expirationDays,
                        "protectionEnabled": protectionEnabled,
                        "validationType": validationType,
                        "validationValue": validationValue,
                    ])
                },
                onCopyLink: { [weak self] in self?.onCopyLink() },
                onShareLink: { [weak self] in self?.onShareLink() },
                onCancelPaylink: { [weak self] in self?.onCancelPaylink() },
                onRefundCancel: { [weak self] in self?.onRefundCancel() },
                onDone: { [weak self] in self?.onDone() }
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

    /// Maps the JS-side `successDetail` dictionary to a Swift struct. Returns
    /// `nil` only when the dictionary itself is nil; missing fields default
    /// to empty strings so the UI never crashes on an incomplete payload.
    static func parseSuccessDetail(_ dict: [String: Any]?) -> PaylinkSuccessDetail? {
        guard let dict else { return nil }
        return PaylinkSuccessDetail(
            claimURL: dict["claimURL"] as? String ?? "",
            claimURLSuffix: dict["claimURLSuffix"] as? String ?? "",
            claimMethod: dict["claimMethod"] as? String ?? "",
            claimableBy: dict["claimableBy"] as? String ?? "",
            amountFormatted: dict["amountFormatted"] as? String ?? "",
            counterparty: dict["counterparty"] as? String ?? "",
            createdOn: dict["createdOn"] as? String ?? "",
            expirationStatus: dict["expirationStatus"] as? String ?? ""
        )
    }
}
