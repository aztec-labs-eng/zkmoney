#!/usr/bin/env ruby
# Regenerates StorybookApp.xcodeproj — the StorybookKit catalogue for NativeUIKit.
#
# A tiny standalone iOS app whose root view is StorybookKit's `Storybook()`,
# which discovers every `#Preview` in the linked NativeUIKit package at runtime.
# Unlike PreviewApp (which vendors ../ios sources as file references for fast
# Xcode canvas previews), this app links the real NativeUIKit SPM library —
# the same component implementations the production app compiles via the
# NativeUI pod — plus swift-storybook's StorybookKit.
#
# Run from this directory:    ruby generate.rb

require "xcodeproj"
require "pathname"
require "fileutils"

ROOT         = Pathname.new(__dir__).expand_path
PROJECT_PATH = ROOT.join("StorybookApp.xcodeproj")

STORYBOOK_REPO = "https://github.com/eure/swift-storybook"
# 2.9.1 is the newest tag whose swift-tools-version (6.0) the installed
# toolchain accepts; 3.0.0 requires swift-tools 6.3 (> Xcode 26.0's Swift 6.2).
STORYBOOK_TAG = "2.9.1"

# --- nuke any prior project so this script is idempotent --------------------
# Keep the committed SPM pin file across the wipe — it lives inside the .xcodeproj.
RESOLVED = PROJECT_PATH.join("project.xcworkspace/xcshareddata/swiftpm/Package.resolved")
resolved_backup = RESOLVED.exist? ? RESOLVED.read : nil
FileUtils.rm_rf(PROJECT_PATH) if PROJECT_PATH.exist?

project = Xcodeproj::Project.new(PROJECT_PATH.to_s, false, 56)
project.root_object.compatibility_version = "Xcode 14.0"
project.root_object.attributes ||= {}
project.root_object.attributes["LastUpgradeCheck"] = "2600"

# --- target ----------------------------------------------------------------
# StorybookKit's `Storybook` view requires iOS 17 (the package floor is 16);
# NativeUIKit itself stays at the production 15.1 minimum — this bump is
# catalogue-only, and matches PreviewApp's 17.0 deployment target.
target = project.new_target(:application, "StorybookApp", :ios, "17.0")

target.build_configurations.each do |cfg|
  s = cfg.build_settings
  s["PRODUCT_BUNDLE_IDENTIFIER"] = "org.obsidion.NativeUIStorybook"
  s["PRODUCT_NAME"]              = "StorybookApp"
  s["INFOPLIST_FILE"]            = "Resources/Info.plist"
  s["IPHONEOS_DEPLOYMENT_TARGET"] = "17.0"
  s["SWIFT_VERSION"]             = "5.9"
  s["TARGETED_DEVICE_FAMILY"]    = "1" # iPhone
  s["GENERATE_INFOPLIST_FILE"]   = "NO"
  s["CODE_SIGN_STYLE"]           = "Automatic"
  s["CODE_SIGNING_ALLOWED"]      = "NO"
  s["CODE_SIGNING_REQUIRED"]     = "NO"
  s["ENABLE_PREVIEWS"]           = "YES"
  s["SUPPORTS_MACCATALYST"]      = "NO"
  # NativeUIKit links statically; without -all_load the linker dead-strips the
  # #Preview registrations StorybookKit discovers at runtime (swift-storybook
  # README documents this). Catalogue target only — production is untouched.
  s["OTHER_LDFLAGS"] = ["-all_load"]
  if cfg.name == "Debug"
    s["SWIFT_OPTIMIZATION_LEVEL"]            = "-Onone"
    s["SWIFT_ACTIVE_COMPILATION_CONDITIONS"] = "DEBUG"
    s["ONLY_ACTIVE_ARCH"]                    = "YES"
  else
    s["SWIFT_COMPILATION_MODE"]   = "wholemodule"
    s["SWIFT_OPTIMIZATION_LEVEL"] = "-O"
  end
end

# --- sources / plist ---------------------------------------------------------
sources_group   = project.main_group.new_group("Sources", nil, :group)
resources_group = project.main_group.new_group("Resources", nil, :group)

main_ref = sources_group.new_reference("Sources/StorybookAppMain.swift")
target.source_build_phase.add_file_reference(main_ref)
resources_group.new_reference("Resources/Info.plist")

# --- swift packages ----------------------------------------------------------
local_pkg = project.new(Xcodeproj::Project::Object::XCLocalSwiftPackageReference)
local_pkg.relative_path = ".." # modules/native-ui — the NativeUIKit package root
project.root_object.package_references << local_pkg

remote_pkg = project.new(Xcodeproj::Project::Object::XCRemoteSwiftPackageReference)
remote_pkg.repositoryURL = STORYBOOK_REPO
remote_pkg.requirement = { "kind" => "exactVersion", "version" => STORYBOOK_TAG }
project.root_object.package_references << remote_pkg

# Local package products resolve by name (Xcode leaves `package` unset for
# local references); the remote product pins to its package reference.
native_ui_dep = project.new(Xcodeproj::Project::Object::XCSwiftPackageProductDependency)
native_ui_dep.product_name = "NativeUIKit"
target.package_product_dependencies << native_ui_dep

storybook_dep = project.new(Xcodeproj::Project::Object::XCSwiftPackageProductDependency)
storybook_dep.product_name = "StorybookKit"
storybook_dep.package = remote_pkg
target.package_product_dependencies << storybook_dep

# --- UI test target (drives the catalogue on-simulator) ----------------------
ui_target = project.new_target(:ui_test_bundle, "StorybookAppUITests", :ios, "17.0")
ui_target.add_dependency(target)
ui_target.build_configurations.each do |cfg|
  s = cfg.build_settings
  s["TEST_TARGET_NAME"]           = "StorybookApp"
  s["PRODUCT_BUNDLE_IDENTIFIER"]  = "org.obsidion.NativeUIStorybookUITests"
  s["IPHONEOS_DEPLOYMENT_TARGET"] = "17.0"
  s["SWIFT_VERSION"]              = "5.9"
  s["GENERATE_INFOPLIST_FILE"]    = "YES"
  s["CODE_SIGN_STYLE"]            = "Automatic"
  s["CODE_SIGNING_ALLOWED"]       = "NO"
  s["CODE_SIGNING_REQUIRED"]      = "NO"
end

ui_tests_group = project.main_group.new_group("UITests", nil, :group)
Dir.glob(ROOT.join("UITests/*.swift")).sort.each do |path|
  rel = Pathname.new(path).relative_path_from(ROOT).to_s
  ui_target.source_build_phase.add_file_reference(ui_tests_group.new_reference(rel))
end

# --- shared scheme -----------------------------------------------------------
project.save

scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target)
scheme.add_test_target(ui_target)
scheme.set_launch_target(target)
scheme.save_as(project.path, "StorybookApp", true)

if resolved_backup
  FileUtils.mkdir_p(RESOLVED.dirname)
  RESOLVED.write(resolved_backup)
end

puts "✓ Generated #{PROJECT_PATH.basename} (NativeUIKit + StorybookKit #{STORYBOOK_TAG})"
