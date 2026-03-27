import ExpoModulesCore

public class NativeActivityModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeActivity")

        View(NativeActivityExpoView.self) {
            Events(
                "onBack",
                "onTransactionTap"
            )

            Prop("transactions") { (view, json: String?) in
                DispatchQueue.main.async {
                    view.viewModel.updateTransactions(from: json ?? "[]")
                }
            }
        }
    }
}
