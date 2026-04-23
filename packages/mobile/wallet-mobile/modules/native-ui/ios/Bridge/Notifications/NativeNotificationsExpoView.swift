import ExpoModulesCore
import SwiftUI

struct NativeNotificationDTO: Decodable {
    let id: String
    let title: String
    let description: String
    let timestampMs: Double
    let systemIcon: String
    var isUnread: Bool = false
}

final class NotificationsViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var notifications: [AppNotification] = []
}

struct NativeNotificationsContentView: View {
    @ObservedObject var viewModel: NotificationsViewModel
    var onBack: () -> Void
    var onSettings: () -> Void
    var onClearAll: () -> Void
    var onNotificationTap: (String) -> Void

    var body: some View {
        NotificationsView(
            notifications: viewModel.notifications,
            onBack: onBack,
            onSettings: onSettings,
            onClearAll: onClearAll,
            onNotificationTap: onNotificationTap
        )
        .opacity(viewModel.visible ? 1 : 0)
        .allowsHitTesting(viewModel.visible)
    }
}

public final class NativeNotificationsExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeNotificationsContentView>?
    let viewModel = NotificationsViewModel()

    let onBack = EventDispatcher()
    let onSettings = EventDispatcher()
    let onClearAll = EventDispatcher()
    let onNotificationTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeNotificationsContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onSettings: { [weak self] in self?.onSettings() },
                onClearAll: { [weak self] in self?.onClearAll() },
                onNotificationTap: { [weak self] id in self?.onNotificationTap(["id": id]) }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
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

    static func decode(_ json: String?) -> [AppNotification] {
        guard let json, let data = json.data(using: .utf8) else { return [] }
        do {
            let dtos = try JSONDecoder().decode([NativeNotificationDTO].self, from: data)
            return dtos.map { dto in
                AppNotification(
                    id: dto.id,
                    title: dto.title,
                    description: dto.description,
                    timestamp: Date(timeIntervalSince1970: dto.timestampMs / 1000),
                    systemIcon: dto.systemIcon,
                    isUnread: dto.isUnread
                )
            }
        } catch {
            print("[NativeNotifications] Failed to decode notifications: \(error)")
            return []
        }
    }
}
