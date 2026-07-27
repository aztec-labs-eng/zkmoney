import ExpoModulesCore

public class NativeAccountPrivacyModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeAccountPrivacy")

        View(NativeAccountPrivacyExpoView.self) {
            Events(
                "onBack",
                "onEditAvatar",
                "onEditTag",
                "onEditEmail",
                "onZkPassportTap",
                "onLinkXAccount",
                "onUnlinkXAccount",
                "onDiscoverabilityToggle",
                "onUsageMetricsToggle",
                "onResetMetricsIdTap"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("tag") { (view, tag: String?) in
                DispatchQueue.main.async {
                    view.viewModel.tag = (tag?.isEmpty == false) ? tag : nil
                }
            }

            Prop("emailMasked") { (view, emailMasked: String?) in
                DispatchQueue.main.async {
                    view.viewModel.emailMasked = emailMasked
                }
            }

            Prop("zkPassportState") { (view, state: String?) in
                DispatchQueue.main.async {
                    view.viewModel.zkPassportState = state ?? "unverified"
                }
            }

            Prop("xAccountState") { (view, state: String?) in
                DispatchQueue.main.async {
                    view.viewModel.xAccountState = state ?? "unlinked"
                }
            }

            Prop("xHandle") { (view, handle: String?) in
                DispatchQueue.main.async {
                    view.viewModel.xHandle = handle
                }
            }

            Prop("discoverable") { (view, discoverable: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.discoverable = discoverable ?? false
                }
            }

            Prop("usageMetricsEnabled") { (view, enabled: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.usageMetricsEnabled = enabled ?? false
                }
            }
        }
    }
}
