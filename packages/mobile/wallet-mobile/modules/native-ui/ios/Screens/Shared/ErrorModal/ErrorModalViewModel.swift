import SwiftUI

final class ErrorModalViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var title: String = ""
    @Published var message: String = ""
    /// Raw technical payload (e.g. a simulator error), rendered smaller under the message.
    @Published var detail: String = ""
    /// "error" shows the Report button; "info" hides it.
    @Published var kind: String = "error"
}
