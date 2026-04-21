import ExpoModulesCore
import SwiftUI

class WalletHistoryViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var walletName: String = ""
    @Published var walletAddress: String = ""
    @Published var walletImageUrl: String?
    @Published var transactions: [WalletHistoryTx] = []
    /// Gates the bottom Withdraw button. Disabled when there is no L2 balance
    /// in the selected token for this wallet.
    @Published var withdrawEnabled: Bool = true
}

public final class NativeWalletHistoryExpoView: ExpoView {
    private var hostingController: UIHostingController<WalletHistoryContentView>?
    let viewModel = WalletHistoryViewModel()

    let onDepositAgainTap = EventDispatcher()
    let onWithdrawTap = EventDispatcher()
    let onWithdrawToNewAddressTap = EventDispatcher()
    let onRetryFinalizationTap = EventDispatcher()
    let onOpenExplorer = EventDispatcher()
    let onBack = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = WalletHistoryContentView(
                viewModel: viewModel,
                onDepositAgainTap: { [weak self] in self?.onDepositAgainTap() },
                onWithdrawTap: { [weak self] in self?.onWithdrawTap() },
                onWithdrawToNewAddressTap: { [weak self] in self?.onWithdrawToNewAddressTap() },
                onRetryFinalizationTap: { [weak self] handle in
                    self?.onRetryFinalizationTap(["handle": handle])
                },
                onOpenExplorer: { [weak self] hash in
                    self?.onOpenExplorer(["hash": hash])
                },
                onBack: { [weak self] in self?.onBack() }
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

/// Convert a [String: Any] dict from React Native into a typed `WalletHistoryTx`.
/// Returns nil if required fields are missing.
func walletHistoryTxFromDict(_ dict: [String: Any]) -> WalletHistoryTx? {
    guard
        let id = dict["id"] as? String,
        let typeRaw = dict["type"] as? String,
        let amount = dict["amount"] as? String,
        let timeLabel = dict["timeLabel"] as? String,
        let dateLabel = dict["dateLabel"] as? String,
        let status = dict["status"] as? String
    else {
        return nil
    }

    let direction: TransactionDirection = typeRaw == "withdrawal" ? .withdrawal : .deposit
    let errorMessage = dict["errorMessage"] as? String
    let bridgePhase = (dict["bridgePhase"] as? String) ?? ""
    let progress = bridgeProgressFromDict(dict["progress"] as? [String: Any])
    let l1TxHash = dict["l1TxHash"] as? String
    let retryHandle = dict["retryHandle"] as? String

    return WalletHistoryTx(
        id: id,
        direction: direction,
        amount: amount,
        timeLabel: timeLabel,
        dateLabel: dateLabel,
        status: status,
        errorMessage: errorMessage,
        bridgePhase: bridgePhase,
        progress: progress,
        l1TxHash: l1TxHash,
        retryHandle: retryHandle
    )
}

/// Parse the optional `progress` payload (steps + currentLabel + isExpandable).
private func bridgeProgressFromDict(_ dict: [String: Any]?) -> BridgeProgress? {
    guard
        let dict = dict,
        let stepsRaw = dict["steps"] as? [[String: Any]],
        let currentLabel = dict["currentLabel"] as? String,
        let isExpandable = dict["isExpandable"] as? Bool
    else {
        return nil
    }

    let steps: [ProgressStep] = stepsRaw.compactMap { stepDict in
        guard
            let key = stepDict["key"] as? String,
            let label = stepDict["label"] as? String,
            let state = stepDict["state"] as? String
        else {
            return nil
        }
        let explorerUrl = stepDict["explorerUrl"] as? String
        return ProgressStep(key: key, label: label, state: state, explorerUrl: explorerUrl)
    }

    return BridgeProgress(steps: steps, currentLabel: currentLabel, isExpandable: isExpandable)
}
