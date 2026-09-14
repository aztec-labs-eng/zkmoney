import ExpoModulesCore

public class NativeActivityModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeActivity")

        View(NativeActivityExpoView.self) {
            Events(
                "onBack",
                "onFilterChange",
                "onTransactionTap",
                "onTransactionAction",
                "onRecoveryTap",
                "onRefresh"
            )

            Prop("transactions") { (view, json: String?) in
                let parsed = NativeHomeTransactionMapper.decode(json, onAction: { [weak view] id, actionId in
                    view?.onTransactionAction(["id": id, "actionId": actionId])
                })
                DispatchQueue.main.async { view.viewModel.transactions = parsed }
            }

            Prop("activeFilter") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.activeFilter = value.flatMap { ActivityFilter(rawValue: $0) }
                }
            }

            Prop("showsBackButton") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.showsBackButton = value ?? true }
            }

            Prop("isRefreshing") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.isRefreshing = value ?? false }
            }

            Prop("isSyncing") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.isSyncing = value ?? false }
            }
        }
    }
}
