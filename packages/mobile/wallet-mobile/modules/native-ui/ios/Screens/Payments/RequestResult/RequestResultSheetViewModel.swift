import SwiftUI

final class RequestResultSheetViewModel: ObservableObject {
    @Published var visible = false
    @Published var title = ""
    @Published var variant = "sent"
}
