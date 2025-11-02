// BBSwiftModule.swift
// Minimal Swift module definition for BBSwift
//
// This file exists solely to create the BBSwift Swift module, which is required
// for CocoaPods to correctly link the Rust static library (libBBSwiftLib.a) from
// the XCFramework.
//
// The actual cryptographic implementations are in the Rust library, exposed via
// C ABI (bbswift.h), and called directly from Objective-C++ JSI bindings.
// No Swift bridge code is used in the JSI path.

import Foundation

/// BBSwift module marker
/// This enum exists only to define the BBSwift module namespace.
/// All actual functionality is in the Rust library (libBBSwiftLib.a).
public enum BBSwift {
    /// Module version
    public static let version = "0.1.0"
    
    /// Module description
    public static let description = "Barretenberg cryptographic library (Rust + C ABI)"
}

