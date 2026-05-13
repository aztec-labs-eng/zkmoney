import SwiftUI

class NewPaymentViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var contacts: [ContactOption] = []
    @Published var showBack: Bool = true
}
