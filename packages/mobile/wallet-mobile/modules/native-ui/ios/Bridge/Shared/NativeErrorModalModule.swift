import ExpoModulesCore

public class NativeErrorModalModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeErrorModal")

        View(NativeErrorModalExpoView.self) {
            Events(
                "onDismiss",
                "onReport"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("title") { (view, title: String?) in
                DispatchQueue.main.async {
                    view.viewModel.title = title ?? ""
                }
            }

            Prop("message") { (view, message: String?) in
                DispatchQueue.main.async {
                    view.viewModel.message = message ?? ""
                }
            }

            Prop("detail") { (view, detail: String?) in
                DispatchQueue.main.async {
                    view.viewModel.detail = detail ?? ""
                }
            }

            Prop("showReport") { (view, showReport: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.showReport = showReport ?? false
                }
            }
        }
    }
}
