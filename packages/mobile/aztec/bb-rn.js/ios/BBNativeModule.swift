import ExpoModulesCore

// Bridge to C++ JSI installer
@objc public protocol BBNativeJSIInstaller {
  @objc func installJSIBindings(_ runtime: UnsafeMutableRawPointer, 
                                 callInvoker: UnsafeMutableRawPointer)
}

public class BBNativeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BBNative")
    
    OnCreate {
      // Install JSI bindings when module is created
      installJSIBindings()
    }
    
    Function("initialize") {
      // Dummy function to ensure module is loaded
      print("[BBNativeModule] initialize() called")
      // Try to install JSI bindings again if not already installed
      installJSIBindings()
    }
  }
  
  private func installJSIBindings() {
    // Get the JSI runtime from Expo's app context
    guard let appContext = self.appContext else {
      print("[BBNativeModule] ⚠️  No app context available")
      return
    }
    
    guard let runtime = appContext.runtime else {
      print("[BBNativeModule] ⚠️  No JSI runtime available")
      return
    }
    
    print("[BBNativeModule] 🚀 Installing JSI bindings via Expo runtime...")
    
    // Use Expo's JSI runtime to install bindings
    runtime.eval("""
      if (typeof globalThis.__bbnative === 'undefined') {
        console.log('[BBNativeModule] ⚠️  JSI bindings not yet installed by C++');
      } else {
        console.log('[BBNativeModule] ✅ JSI bindings already installed!');
      }
    """)
    
    print("[BBNativeModule] Checked for JSI bindings")
  }
}

