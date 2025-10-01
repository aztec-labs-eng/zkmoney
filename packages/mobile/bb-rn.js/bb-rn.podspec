require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "bb-rn"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/obsidionlabs/obsidion-wallet"
  s.license      = package["license"]
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "18.0" }
  s.source       = { :git => "https://github.com/obsidionlabs/obsidion-wallet.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift}"
  s.requires_arc = true

  # React Native dependency
  s.dependency "React-Core"
  
  # BBSwift dependency - note: Don't specify path here, it's in the main Podfile
  s.dependency "BBSwift"
  
  # Swift version
  s.swift_version = "6.0"
  
  # iOS deployment target
  s.ios.deployment_target = "18.0"
  
  # Framework dependencies
  s.frameworks = "Foundation"
  
  # Module map
  s.module_name = "BBNative"
end 