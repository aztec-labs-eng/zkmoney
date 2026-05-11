import SwiftUI

class AddressEntrySheetViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var title: String = "Withdraw to L1"
    @Published var subtitle: String = ""
    @Published var address: String = ""
    @Published var alias: String = ""
}
