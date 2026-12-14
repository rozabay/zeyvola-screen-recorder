// swift-tools-version:5.9
// Zeyvola macOS recording helper. Apple system frameworks only; no third-party packages.
// The shipped binary is built by build.sh (swiftc, universal); this manifest is for the tests:
// `swift test` (Swift Testing, part of the toolchain). Tests/ never goes into the helper.
import PackageDescription

let package = Package(
    name: "ZeyvolaRecorder",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "zeyvola-recorder", targets: ["ZeyvolaRecorder"]),
    ],
    dependencies: [
        .package(path: "../test-support"),
    ],
    targets: [
        .executableTarget(
            name: "ZeyvolaRecorder",
            path: "Sources/ZeyvolaRecorder",
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("CoreMedia"),
                .linkedFramework("CoreVideo"),
                .linkedFramework("AppKit"),
            ]
        ),
        .testTarget(
            name: "ZeyvolaRecorderTests",
            dependencies: ["ZeyvolaRecorder", .product(name: "HelperTesting", package: "test-support")],
            path: "Tests/ZeyvolaRecorderTests"
        ),
    ]
)
