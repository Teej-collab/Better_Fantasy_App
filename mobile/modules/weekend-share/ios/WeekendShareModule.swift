import ExpoModulesCore
import UIKit

// Shares several files at once (2026-12-01): the scenario cards go out
// together, so Messages shows them as one photo stack to swipe through.
// expo-sharing and React Native's Share take a single file.
public class WeekendShareModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WeekendShare")

    // file:// paths in; resolves true if the person sent them somewhere.
    AsyncFunction("shareFiles") { (paths: [String], promise: Promise) in
      let urls = paths.compactMap { URL(string: $0) }.filter { $0.isFileURL }
      guard !urls.isEmpty else {
        promise.reject("E_NO_FILES", "Nothing to share.")
        return
      }
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        promise.reject("E_NO_VIEW", "Couldn't open the share sheet.")
        return
      }
      let sheet = UIActivityViewController(activityItems: urls, applicationActivities: nil)
      sheet.completionWithItemsHandler = { _, completed, _, _ in
        promise.resolve(completed)
      }
      // iPad: anchor the sheet to the bottom of the screen.
      if let popover = sheet.popoverPresentationController {
        popover.sourceView = presenter.view
        popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.maxY, width: 0, height: 0)
      }
      presenter.present(sheet, animated: true)
    }.runOnQueue(.main)
  }
}
