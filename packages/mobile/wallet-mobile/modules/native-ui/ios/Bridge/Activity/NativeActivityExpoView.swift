import ExpoModulesCore
import SwiftUI

final class ActivityViewModel: ObservableObject {
    @Published var transactions: [HomeTransaction] = []
    @Published var activeFilter: ActivityFilter? = nil
}

struct NativeActivityContentView: View {
    @ObservedObject var viewModel: ActivityViewModel
    var onBack: () -> Void
    var onFilterTap: () -> Void
    var onTransactionTap: (String) -> Void
    var onFilterChange: (String?) -> Void

    var body: some View {
        ActivityView(
            transactions: viewModel.transactions,
            recovery: nil,
            activeFilter: Binding(
                get: { viewModel.activeFilter },
                set: { newValue in
                    viewModel.activeFilter = newValue
                    onFilterChange(newValue?.rawValue)
                }
            ),
            onBack: onBack,
            onFilterTap: onFilterTap,
            onTransactionTap: onTransactionTap
        )
    }
}

public final class NativeActivityExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeActivityContentView>?
    let viewModel = ActivityViewModel()

    let onBack = EventDispatcher()
    let onFilterChange = EventDispatcher()
    let onTransactionTap = EventDispatcher()
    let onRecoveryTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeActivityContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onFilterTap: {},
                onTransactionTap: { [weak self] id in self?.onTransactionTap(["id": id]) },
                onFilterChange: { [weak self] filter in
                    self?.onFilterChange(["filter": filter ?? NSNull()])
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
}
