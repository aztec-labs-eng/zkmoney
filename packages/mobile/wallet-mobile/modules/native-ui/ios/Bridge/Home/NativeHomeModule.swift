import ExpoModulesCore
import SwiftUI

public class NativeHomeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeHome")

        View(NativeHomeExpoView.self) {
            Events(
                "onScanTap",
                "onNotificationTap",
                "onAvatarTap",
                "onDepositTap",
                "onSendTap",
                "onReceiveTap",
                "onInviteTap",
                "onInviteDismiss",
                "onBalanceErrorClose",
                "onBalanceErrorReport",
                "onTransactionTap",
                "onTransactionAction",
                "onSeeAllTap",
                "onRefresh",
                "onRequestCardAction",
                "onRegistrationBadgeTap"
            )

            Prop("userName") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.userName = value ?? "" }
            }

            Prop("userHandle") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.userHandle = value ?? "" }
            }

            Prop("balanceAmount") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.balanceAmount = value ?? "$0.00" }
            }

            Prop("userHasFunded") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.userHasFunded = value ?? false }
            }

            Prop("hasUnviewedStory") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.hasUnviewedStory = value ?? false }
            }

            Prop("hasUnreadNotifications") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.hasUnreadNotifications = value ?? false }
            }

            Prop("registrationState") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.registrationState = value ?? "none" }
            }

            Prop("showInviteCard") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.showInviteCard = value ?? true }
            }

            Prop("balanceError") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.balanceError = value }
            }

            Prop("transactions") { (view, json: String?) in
                let parsed = NativeHomeTransactionMapper.decode(json, onAction: { [weak view] id, actionId in
                    view?.onTransactionAction(["id": id, "actionId": actionId])
                })
                DispatchQueue.main.async { view.viewModel.transactions = parsed }
            }

            Prop("pendingTransactions") { (view, json: String?) in
                let parsed = NativeHomeTransactionMapper.decode(json, onAction: { [weak view] id, actionId in
                    view?.onTransactionAction(["id": id, "actionId": actionId])
                })
                DispatchQueue.main.async { view.viewModel.pendingTransactions = parsed }
            }

            Prop("isRefreshing") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.isRefreshing = value ?? false }
            }

            Prop("isPullRefreshing") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.isPullRefreshing = value ?? false }
            }

            Prop("isInitialLoad") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.isInitialLoad = value ?? false }
            }

            Prop("latestRequest") { (view, json: String?) in
                struct CardDTO: Decodable {
                    let id: String
                    let tag: String
                    let timestampMs: Double
                    let amountFormatted: String
                    let avatarColorHex: [String]
                }
                var model: HomeRequestCardModel? = nil
                if let json, let data = json.data(using: .utf8),
                   let dto = try? JSONDecoder().decode(CardDTO.self, from: data) {
                    model = HomeRequestCardModel(
                        id: dto.id,
                        tag: dto.tag,
                        timestamp: Date(timeIntervalSince1970: dto.timestampMs / 1000),
                        amount: dto.amountFormatted,
                        avatarColors: dto.avatarColorHex.map { Color(hex: $0) }
                    )
                }
                let resolved = model
                DispatchQueue.main.async { view.viewModel.latestRequest = resolved }
            }
        }
    }
}
