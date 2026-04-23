import ExpoModulesCore

public class NativeNotificationsModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeNotifications")

        View(NativeNotificationsExpoView.self) {
            Events(
                "onBack",
                "onSettings",
                "onClearAll",
                "onNotificationTap"
            )

            Prop("notifications") { (view, json: String?) in
                let parsed = NativeNotificationsExpoView.decode(json)
                DispatchQueue.main.async { view.viewModel.notifications = parsed }
            }
        }
    }
}
