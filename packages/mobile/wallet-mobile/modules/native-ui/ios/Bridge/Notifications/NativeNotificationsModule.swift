import ExpoModulesCore

public class NativeNotificationsModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeNotifications")

        View(NativeNotificationsExpoView.self) {
            Events(
                "onBack",
                "onSettings",
                "onMarkAsRead",
                "onNotificationTap"
            )

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }

            Prop("notifications") { (view, json: String?) in
                let parsed = NativeNotificationsExpoView.decode(json)
                DispatchQueue.main.async { view.viewModel.notifications = parsed }
            }
        }
    }
}
