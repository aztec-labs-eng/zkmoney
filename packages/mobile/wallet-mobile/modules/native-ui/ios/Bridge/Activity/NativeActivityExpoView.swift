import ExpoModulesCore
import SwiftUI

class ActivityViewModel: ObservableObject {
    @Published var transactions: [NativeTransactionItem] = []

    func updateTransactions(from json: String) {
        guard let data = json.data(using: .utf8) else { return }
        do {
            let items = try JSONDecoder().decode([NativeTransactionItem].self, from: data)
            self.transactions = items
        } catch {
            print("[NativeActivity] Failed to decode transactions: \(error)")
        }
    }
}

public final class NativeActivityExpoView: ExpoView {
    private var hostingController: UIHostingController<ActivityContentView>?
    let viewModel = ActivityViewModel()

    let onBack = EventDispatcher()
    let onTransactionTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ActivityContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onTransactionTap: { [weak self] id in self?.onTransactionTap(["id": id]) }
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
