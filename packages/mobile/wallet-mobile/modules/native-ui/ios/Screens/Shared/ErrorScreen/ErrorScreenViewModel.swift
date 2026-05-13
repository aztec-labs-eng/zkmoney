import SwiftUI

class ErrorScreenViewModel: ObservableObject {
    @Published var primaryText: String = ""
    @Published var secondaryText: String = ""
    @Published var buttonLabel: String = ""
    @Published var dismissable: Bool = false
}
