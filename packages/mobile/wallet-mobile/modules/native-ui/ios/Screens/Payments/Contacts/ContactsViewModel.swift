import SwiftUI

class ContactsViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var contacts: [ContactOption] = []
}
