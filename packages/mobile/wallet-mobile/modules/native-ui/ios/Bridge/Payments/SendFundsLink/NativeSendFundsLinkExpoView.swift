import ExpoModulesCore
import SwiftUI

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
    // Lazy-start: confirm-sheet appear (arm speculative create) / dismiss.
    let onConfirmMount = EventDispatcher()
    let onConfirmDismiss = EventDispatcher()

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
                onDone: { [weak self] in self?.onDone() },
                onConfirmMount: { [weak self] amount, expirationDays, protectionEnabled, validationType, validationValue in
                    self?.onConfirmMount([
                        "amount": amount,
                        "expirationDays": expirationDays,
                        "protectionEnabled": protectionEnabled,
                        "validationType": validationType,
                        "validationValue": validationValue,
                    ])
                },
                onConfirmDismiss: { [weak self] amount, expirationDays, protectionEnabled, validationType, validationValue in
                    self?.onConfirmDismiss([
                        "amount": amount,
                        "expirationDays": expirationDays,
                        "protectionEnabled": protectionEnabled,
                        "validationType": validationType,
                        "validationValue": validationValue,
                    ])
                }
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
