import ExpoModulesCore
import SwiftUI

public class NativeContactDetailModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeContactDetail")

        View(NativeContactDetailExpoView.self) {
            Events(
                "onBack",
                "onSend",
                "onRequest",
                "onDeposit",
                "onWithdraw",
                "onCancelRequest",
                "onCancelPayment",
                "onIncomingRequestTap",
                "onBridgeTxTap",
                "onDeleteContact",
                "onSeeAllTransactions",
                "onOpenExplorer"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("contact") { (view, json: String?) in
                guard let json = json,
                      let data = json.data(using: .utf8),
                      let dto = try? JSONDecoder().decode(ContactPayloadDTO.self, from: data) else {
                    return
                }
                DispatchQueue.main.async {
                    view.viewModel.contact = dto.resolved
                }
            }

            Prop("messages") { (view, json: String?) in
                guard let json = json,
                      let data = json.data(using: .utf8),
                      let dtos = try? JSONDecoder().decode([ContactChatMessageDTO].self, from: data) else {
                    DispatchQueue.main.async { view.viewModel.messages = [] }
                    return
                }
                let resolved = dtos.compactMap { $0.resolved }
                DispatchQueue.main.async { view.viewModel.messages = resolved }
            }

            Prop("currentUserName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.currentUserName = name ?? "You"
                }
            }

            Prop("currentUserHandle") { (view, handle: String?) in
                DispatchQueue.main.async {
                    view.viewModel.currentUserHandle = handle ?? ""
                }
            }

            Prop("currentUserAvatarColorHex") { (view, hex: [String]?) in
                let colors = (hex ?? ["#A000FF", "#0099FF"]).map { Color(hex: $0) }
                DispatchQueue.main.async {
                    view.viewModel.currentUserAvatarColors = colors
                }
            }
        }
    }
}
