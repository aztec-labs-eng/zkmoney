import ExpoModulesCore

public class NativeTabBarModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeTabBar")

        View(NativeTabBarExpoView.self) {
            Events("onTabPress")

            Prop("activeTab") { (view, activeTab: String?) in
                guard let activeTab = activeTab else { return }
                DispatchQueue.main.async {
                    view.viewModel.activeTab = activeTab
                }
            }

            Prop("tabs") { (view, tabs: [[String: Any]]?) in
                guard let tabs = tabs else { return }
                let decoded: [TabConfig] = tabs.compactMap { dict in
                    guard let name = dict["name"] as? String,
                          let label = dict["label"] as? String,
                          let icon = dict["icon"] as? String else {
                        return nil
                    }
                    return TabConfig(name: name, label: label, icon: icon)
                }
                DispatchQueue.main.async {
                    view.viewModel.tabs = decoded
                }
            }

            Prop("isHidden") { (view, isHidden: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isHidden = isHidden ?? false
                }
            }
        }
    }
}
