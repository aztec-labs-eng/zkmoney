import ExpoModulesCore

public class NativeActivityModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeActivity")

        View(NativeActivityExpoView.self) {
            Events(
                "onBack",
                "onFilterChange",
                "onTransactionTap",
                "onRecoveryTap"
            )

            Prop("transactions") { (view, json: String?) in
                let parsed = NativeHomeTransactionMapper.decode(json)
                DispatchQueue.main.async { view.viewModel.transactions = parsed }
            }

            Prop("activeFilter") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.activeFilter = value.flatMap { ActivityFilter(rawValue: $0) }
                }
            }
        }
    }
}
