import SwiftUI

class AddFundsSheetViewModel: ObservableObject {
    @Published var visible: Bool = false
    /// Whether to surface the "Dev faucet" row. Driven by the React side from
    /// `FAUCET_URL` (empty URL → hidden). The URL itself never reaches Swift —
    /// the row only fires the `onFaucetTap` callback.
    @Published var showFaucet: Bool = false
}
