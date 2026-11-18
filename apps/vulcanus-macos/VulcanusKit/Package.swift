// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "VulcanusKit",
    platforms: [.macOS(.v15)],
    products: [
        .library(name: "VulcanusCore", targets: ["VulcanusCore"]),
        .library(name: "VulcanusUI", targets: ["VulcanusUI"]),
    ],
    dependencies: [
        // Exact pins: upgrades are deliberate.
        .package(url: "https://github.com/groue/GRDB.swift", exact: "7.12.0"),
        .package(url: "https://github.com/gonzalezreal/textual", exact: "0.5.0"),
        .package(url: "https://github.com/jpsim/Yams", exact: "6.2.2"),
    ],
    targets: [
        // Everything the Rust host does: harnesses, sandbox, capabilities, skills, store, workspace.
        .target(
            name: "VulcanusCore",
            dependencies: [.product(name: "GRDB", package: "GRDB.swift"), .product(name: "Yams", package: "Yams")]
        ),
        .target(
            name: "VulcanusUI",
            dependencies: ["VulcanusCore", .product(name: "Textual", package: "textual")],
            resources: [
                .copy("Resources/statue-light.jpg"), .copy("Resources/statue-dark.jpg"), .copy("Resources/FunnelDisplay.ttf"),
                .copy("Resources/FunnelDisplay-OFL.txt"),
            ]
        ),
        .testTarget(name: "VulcanusCoreTests", dependencies: ["VulcanusCore"]),
        .testTarget(name: "VulcanusUITests", dependencies: ["VulcanusUI"]),
    ]
)
