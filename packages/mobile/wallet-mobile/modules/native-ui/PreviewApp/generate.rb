#!/usr/bin/env ruby
# Regenerates PreviewApp.xcodeproj from the SwiftUI sources under ../ios/.
#
# This project is a tiny standalone SwiftUI iOS app whose sole purpose is to
# host Xcode SwiftUI Previews for the views shipped by the NativeUI pod. It
# links zero React Native / Expo / JSI machinery, so the previewer process
# starts in seconds instead of crashing in a respawn loop.
#
# Run from this directory:    ruby generate.rb
# Or from anywhere:            ruby /abs/path/to/generate.rb

require "xcodeproj"
require "pathname"
require "fileutils"
require "set"

ROOT          = Pathname.new(__dir__).expand_path
PROJECT_PATH  = ROOT.join("PreviewApp.xcodeproj")
NATIVE_UI_IOS = ROOT.join("..", "ios").expand_path

# Source folders inside ../ios/ that we vendor into the preview app.
# Bridge/ is intentionally excluded — those files import ExpoModulesCore.
SOURCE_DIRS = %w[Screens Components Theme Shapes Models].freeze

# Files inside SOURCE_DIRS that we still have to skip because they reference
# symbols that live in Bridge/*ExpoView.swift (i.e. ViewModels colocated with
# the ExpoView wrapper rather than with the SwiftUI view itself).
#
# As of the last ViewModel migration this list is empty — every VM has been
# split out into a companion *ViewModel.swift file alongside its ContentView,
# matching the OnboardingV2/* pattern. If a new screen lands with its VM
# still inside its Native*ExpoView.swift file, the right fix is to split
# the VM out (see PreviewApp/migrate_viewmodels.rb for the one-shot helper),
# but you can also add the ContentView path here as a temporary measure.
EXCLUDED_RELATIVE_PATHS = %w[
  Screens/MessagesInbox/MessagesInboxContentView.swift
].freeze

# Resources to bundle.
ASSET_CATALOG = NATIVE_UI_IOS.join("Assets.xcassets")
FONTS_DIR     = NATIVE_UI_IOS.join("Fonts")

# --- nuke any prior project so this script is idempotent --------------------
FileUtils.rm_rf(PROJECT_PATH) if PROJECT_PATH.exist?

# Bump the project format to one the Xcode 26 preview helper recognises.
# The xcodeproj gem's default is objectVersion=46 / compatibilityVersion="Xcode 3.2"
# (LastUpgradeCheck=1600), which Xcode still builds from the CLI but the new
# JIT preview executor refuses with "Active scheme does not build this file"
# (`buildableEntries = empty` even though target containment finds the file).
# Lifting to "Xcode 14.0" / objectVersion 56 is enough for the preview helper's
# build-graph resolver to populate buildableEntries.
project = Xcodeproj::Project.new(PROJECT_PATH.to_s, false, 56)
project.root_object.compatibility_version = "Xcode 14.0"
project.root_object.attributes ||= {}
project.root_object.attributes["LastUpgradeCheck"] = "2600"

# --- target ----------------------------------------------------------------
target = project.new_target(:application, "PreviewApp", :ios, "15.1")

target.build_configurations.each do |cfg|
  s = cfg.build_settings
  s["PRODUCT_BUNDLE_IDENTIFIER"]            = "org.obsidion.NativeUIPreview"
  s["PRODUCT_NAME"]                         = "PreviewApp"
  s["INFOPLIST_FILE"]                       = "Resources/Info.plist"
  s["IPHONEOS_DEPLOYMENT_TARGET"]           = "17.0"
  s["SWIFT_VERSION"]                        = "5.9"
  s["TARGETED_DEVICE_FAMILY"]               = "1" # iPhone
  s["GENERATE_INFOPLIST_FILE"]              = "NO"
  s["CODE_SIGN_STYLE"]                      = "Automatic"
  s["CODE_SIGNING_ALLOWED"]                 = "NO"
  s["CODE_SIGNING_REQUIRED"]                = "NO"
  s["ASSETCATALOG_COMPILER_GENERATE_ASSET_SYMBOL_EXTENSIONS"] = "NO"
  s["ASSETCATALOG_COMPILER_APPICON_NAME"]                     = ""
  s["ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME"]          = ""
  s["ENABLE_PREVIEWS"]                      = "YES"
  s["SUPPORTS_MACCATALYST"]                 = "NO"
  if cfg.name == "Debug"
    s["SWIFT_COMPILATION_MODE"]    = "singlefile"
    s["SWIFT_OPTIMIZATION_LEVEL"]  = "-Onone"
    s["SWIFT_ACTIVE_COMPILATION_CONDITIONS"] = "DEBUG"
    s["ONLY_ACTIVE_ARCH"]          = "YES"
  else
    s["SWIFT_COMPILATION_MODE"]    = "wholemodule"
    s["SWIFT_OPTIMIZATION_LEVEL"]  = "-O"
  end
end

# --- helpers ---------------------------------------------------------------
def add_file(project, target, abs_path, parent_group, build_phase:)
  rel = Pathname.new(abs_path).relative_path_from(Pathname.new(project.path).dirname).to_s
  ref = parent_group.new_reference(rel)
  case build_phase
  when :sources   then target.source_build_phase.add_file_reference(ref)
  when :resources then target.resources_build_phase.add_file_reference(ref, true)
  end
  ref
end

# --- groups ----------------------------------------------------------------
# Groups have nil path: their contributions to file-reference path resolution
# are empty, so file refs that point at "../ios/..." actually resolve to
# SRCROOT/../ios/..., not SRCROOT/<groupPath>/../ios/... (which would collapse
# to a wrong path inside SRCROOT).
sources_group   = project.main_group.new_group("Sources",   nil, :group)
resources_group = project.main_group.new_group("Resources", nil, :group)
native_ui_group = project.main_group.new_group("NativeUI",  nil, :group)

# --- our own entry point + bridge stubs ------------------------------------
%w[PreviewAppMain.swift PreviewBridgeStubs.swift].each do |fname|
  add_file(project, target,
           ROOT.join("Sources", fname),
           sources_group,
           build_phase: :sources)
end

# --- vendored Swift sources from ../ios ------------------------------------
excluded_set = EXCLUDED_RELATIVE_PATHS.to_set
included_count = 0
skipped = []

SOURCE_DIRS.each do |top|
  top_dir = NATIVE_UI_IOS.join(top)
  next unless top_dir.directory?

  group = native_ui_group.new_group(top, nil, :group)
  Dir.glob(top_dir.join("**", "*.swift")).sort.each do |swift_path|
    rel_within_ios = Pathname.new(swift_path).relative_path_from(NATIVE_UI_IOS).to_s
    if excluded_set.include?(rel_within_ios)
      skipped << rel_within_ios
      next
    end
    add_file(project, target, swift_path, group, build_phase: :sources)
    included_count += 1
  end
end

# --- asset catalog ---------------------------------------------------------
add_file(project, target, ASSET_CATALOG, resources_group, build_phase: :resources) if ASSET_CATALOG.exist?

# --- fonts -----------------------------------------------------------------
if FONTS_DIR.directory?
  fonts_group = resources_group.new_group("Fonts", nil, :group)
  Dir.glob(FONTS_DIR.join("*.ttf")).sort.each do |ttf|
    add_file(project, target, ttf, fonts_group, build_phase: :resources)
  end
end

# --- info.plist (referenced but not compiled/copied) -----------------------
resources_group.new_reference("Resources/Info.plist")

# --- shared scheme so Xcode picks it up immediately ------------------------
project.save

scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target)
scheme.set_launch_target(target)
scheme.save_as(project.path, "PreviewApp", true)

puts "✓ Generated #{PROJECT_PATH.basename}"
puts "  • #{included_count} vendored .swift sources + PreviewAppMain.swift"
puts "  • Skipped #{skipped.size} files referencing Bridge-defined ViewModels:"
skipped.each { |s| puts "      - #{s}" }
puts "    (Edit EXCLUDED_RELATIVE_PATHS in generate.rb after refactoring.)"
