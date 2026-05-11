import SwiftUI

@main
struct PreviewAppMain: App {
    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}

private struct RootView: View {
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("NativeUI Preview Host")
                        .font(.largeTitle.bold())

                    Text("Lightweight host for iterating on the SwiftUI views under modules/native-ui/ios/. Open any file there and hit Resume on the canvas — previews render against this app instead of the full React Native runtime.")
                        .foregroundStyle(.secondary)

                    Text("Bridge/ is intentionally excluded — those wrappers depend on ExpoModulesCore and would drag the whole RN runtime back in.")
                        .font(.callout)
                        .foregroundStyle(.tertiary)
                        .padding(.top, 8)
                }
                .padding(24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .navigationTitle("Previews")
        }
    }
}
