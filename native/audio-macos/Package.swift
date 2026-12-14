// swift-tools-version:5.9
// Tests of the Zeyvola audio helper: `swift test` (Swift Testing, part of the toolchain).
// The helper itself is built by build.sh only: it shares AudioExtract.swift with the recording
// helper (../recorder-macos), a file outside this folder that a SwiftPM target cannot include.
// So these tests run the program build.sh made (bin/zeyvola-audio, or $ZEYVOLA_AUDIO), and the
// extraction logic itself is tested with the recording helper (AudioExtractTests).
import PackageDescription

let package = Package(
    name: "ZeyvolaAudio",
    platforms: [.macOS(.v13)],
    dependencies: [
        .package(path: "../test-support"),
    ],
    targets: [
        .testTarget(
            name: "ZeyvolaAudioTests",
            dependencies: [.product(name: "HelperTesting", package: "test-support")],
            path: "Tests/ZeyvolaAudioTests"
        ),
    ]
)
