require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))
fabric_enabled = ENV['RCT_NEW_ARCH_ENABLED'] == '1'

Pod::Spec.new do |s|
  s.name         = "bb-rn"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/obsidionlabs/obsidion-wallet"
  s.license      = package["license"]
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/obsidionlabs/obsidion-wallet.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift}"
  s.requires_arc = true

  # React Native dependencies (New Architecture compatible)
  s.dependency "React"
  s.dependency "React-callinvoker"
  
  if fabric_enabled
    install_modules_dependencies(s)
  else
    s.dependency "React-Core"
  end
  
  # BBSwift dependency
  s.dependency "BBSwift"
  
  # Swift version
  s.swift_version = "6.0"
  
  # iOS deployment target
  s.ios.deployment_target = "15.1"
  
  # Framework dependencies
  s.frameworks = "Foundation"
  
  # Module map
  s.module_name = "BBNative"
end