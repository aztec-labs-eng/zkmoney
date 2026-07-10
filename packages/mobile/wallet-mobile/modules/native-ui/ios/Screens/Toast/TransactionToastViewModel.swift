import SwiftUI

final class TransactionToastViewModel: ObservableObject {
    @Published var visible = false
    /// loading | success | error
    @Published var status = "loading"
    @Published var message = ""
}
