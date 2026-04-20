import ExpoModulesCore

public class NativeHomeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeHome")

        View(NativeHomeExpoView.self) {
            Events("onSearchTap", "onScanTap", "onNotificationTap", "onProfileTap", "onMessagesTap", "onAddFundsTap", "onSendFundsTap", "onCardTap")

            Prop("unreadMessageCount") { (view, count: Int?) in
                DispatchQueue.main.async {
                    view.viewModel.unreadMessageCount = count ?? 0
                }
            }

            Prop("cards") { (view, cards: [[String: Any]]?) in
                guard let cards = cards else { return }
                let decoded: [CardData] = cards.compactMap { dict in
                    guard let id = dict["id"] as? String,
                          let label = dict["label"] as? String,
                          let title = dict["title"] as? String,
                          let description = dict["description"] as? String,
                          let step = dict["step"] as? Int,
                          let totalSteps = dict["totalSteps"] as? Int else {
                        return nil
                    }
                    let hasImage = dict["hasImage"] as? Bool
                    let titleSize = dict["titleSize"] as? Int
                    let imageName = dict["imageName"] as? String
                    let hasGradientBackground = dict["hasGradientBackground"] as? Bool
                    return CardData(id: id, label: label, title: title, description: description, step: step, totalSteps: totalSteps, hasImage: hasImage, titleSize: titleSize, imageName: imageName, hasGradientBackground: hasGradientBackground)
                }
                DispatchQueue.main.async {
                    view.viewModel.cards = decoded
                }
            }
        }
    }
}
