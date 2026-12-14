// swift-tools-version:5.9
// Zeyvola pointer helper. AppKit and Foundation only; no third-party packages.
// The shipped binary is built by build.sh (swiftc, universal); this manifest is for the tests:
// `swift test` (Swift Testing, part of the toolchain). Tests/ never goes into the helper.
import PackageDescription

let package = Package(
    name: "ZeyvolaInput",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "zeyvola-input", targets: ["ZeyvolaInput"]),
    ],
    dependencies: [
        .package(path: "../test-support"),
    ],
    targets: [
        .executableTarget(name: "ZeyvolaInput", path: "Sources", linkerSettings: [.linkedFramework("AppKit")]),
        .testTarget(
            name: "ZeyvolaInputTests",
            dependencies: ["ZeyvolaInput", .product(name: "HelperTesting", package: "test-support")],
            path: "Tests/ZeyvolaInputTests"
        ),
    ]
)
