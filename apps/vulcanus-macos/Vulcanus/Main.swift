import Foundation
import VulcanusCore
import VulcanusUI

/// The app binary is also the harness bridge (`__bridge`) and the headless sandbox CLI (`sandbox`),
/// as in the Tauri build, so those subcommands are handled before any UI starts.
@main
enum Main {
    static func main() {
        if let code = Subcommands.run(CommandLine.arguments) {
            exit(code)
        }
        VulcanusApp.main()
    }
}
