// App iPhone « Team Adrien&Emily » (05/12/2026, demande d'Adrien).
//
// Une coquille native qui affiche team.alteore.com en plein écran : Team reste
// le même site, chaque mise à jour poussée sur main arrive aussitôt dans l'app,
// sans republier l'app. Compilée avec le dernier SDK d'Apple (Mac de GitHub),
// elle a droit à tout l'écran, y compris l'écran avant de l'iPhone Duo, là où
// Safari n'en a qu'une partie.

import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = WebViewController()
        window.backgroundColor = WebViewController.fond
        window.makeKeyAndVisible()
        self.window = window
        return true
    }
}
