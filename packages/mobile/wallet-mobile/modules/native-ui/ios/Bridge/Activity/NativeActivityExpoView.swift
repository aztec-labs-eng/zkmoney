import ExpoModulesCore
import SwiftUI

struct NativeActivityContentView: View {
    @ObservedObject var viewModel: ActivityViewModel
    var onBack: () -> Void
    var onFilterTap: () -> Void
    var onTransactionTap: (String) -> Void
    var onFilterChange: (String?) -> Void
    var onRefresh: () -> Void

    var body: some View {
        ActivityView(
            transactions: viewModel.transactions,
            recovery: nil,
            activeFilter: $viewModel.activeFilter,
            showBack: viewModel.showsBackButton,
            onBack: onBack,
            onFilterTap: onFilterTap,
            onTransactionTap: onTransactionTap,
            isRefreshing: viewModel.isRefreshing,
            isSyncing: viewModel.isSyncing,
            // Closure provider so the anchor's re-fire guard reads the live
            // value — capturing the Bool would freeze it at creation time.
            isRefreshingProvider: { [viewModel] in viewModel.isRefreshing },
            onRefresh: onRefresh
        )
        .onChange(of: viewModel.activeFilter) { newValue in
            onFilterChange(newValue?.rawValue)
        }
    }
}

public final class NativeActivityExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeActivityContentView>?
    let viewModel = ActivityViewModel()

    let onBack = EventDispatcher()
    let onFilterChange = EventDispatcher()
    let onTransactionTap = EventDispatcher()
    let onTransactionAction = EventDispatcher()
    let onRecoveryTap = EventDispatcher()
    let onRefresh = EventDispatcher()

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
                },
                onRefresh: { [weak self] in self?.onRefresh() }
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
