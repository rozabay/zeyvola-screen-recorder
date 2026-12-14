// swift-tools-version:5.9
// Test-only code shared by the macOS helpers' test targets (recorder-macos, input-macos,
// audio-macos): temporary folders, synthetic media and running a built helper through pipes.
// No helper links it. Apple frameworks only (Foundation, AVFoundation, Core Media, Core Video).
import PackageDescription

let package = Package(
    name: "HelperTesting",
    platforms: [.macOS(.v13)],
    products: [.library(name: "HelperTesting", targets: ["HelperTesting"])],
    targets: [.target(name: "HelperTesting", path: "Sources/HelperTesting")]
)
