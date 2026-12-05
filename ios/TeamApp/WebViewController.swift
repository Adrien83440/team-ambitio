import UIKit
import WebKit

/// Affiche Team. Les pages de team.alteore.com restent dans l'app ; tout le
/// reste (WhatsApp, téléphone, e-mail, Meet, sites extérieurs) s'ouvre dans
/// l'app qui convient ou dans Safari.
final class WebViewController: UIViewController {

    /// Page d'ouverture : Leads Live. Le reste de Team reste accessible par le
    /// menu, selon le rôle, exactement comme sur le site.
    static let accueil = URL(string: "https://team.alteore.com/sales-leads.html")!
    /// Domaines qui restent DANS l'app (pages de Team et connexion Firebase).
    static let domainesInternes: Set<String> = ["team.alteore.com", "ambitio-team.firebaseapp.com"]
    /// Fond sombre de Team, visible le temps du chargement.
    static let fond = UIColor(red: 7 / 255, green: 8 / 255, blue: 15 / 255, alpha: 1)

    private var webView: WKWebView!
    private let chargement = UIActivityIndicatorView(style: .large)
    private let panne = UIStackView()
    private var telechargements: [WKDownload: URL] = [:]

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Self.fond

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()              // session Firebase gardée d'un lancement à l'autre
        config.allowsInlineMediaPlayback = true           // vidéos et audio du Dialer dans la page
        config.mediaTypesRequiringUserActionForPlayback = []
        config.applicationNameForUserAgent = "TeamAdrienEmilyApp/1.0"   // repère côté site si besoin

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.isOpaque = false
        webView.backgroundColor = Self.fond
        webView.scrollView.backgroundColor = Self.fond
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])

        chargement.color = .white
        chargement.hidesWhenStopped = true
        chargement.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(chargement)
        NSLayoutConstraint.activate([
            chargement.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            chargement.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])

        preparerPanne()
        chargement.startAnimating()
        webView.load(URLRequest(url: Self.accueil))
    }

    // MARK: - Écran « pas de connexion »

    private func preparerPanne() {
        let titre = UILabel()
        titre.text = "Team ne répond pas"
        titre.font = .boldSystemFont(ofSize: 20)
        titre.textColor = .white
        let texte = UILabel()
        texte.text = "Vérifie ta connexion internet, puis réessaie."
        texte.font = .systemFont(ofSize: 15)
        texte.textColor = UIColor(white: 1, alpha: 0.7)
        texte.numberOfLines = 0
        texte.textAlignment = .center
        let bouton = UIButton(type: .system)
        bouton.setTitle("Réessayer", for: .normal)
        bouton.titleLabel?.font = .boldSystemFont(ofSize: 17)
        bouton.addTarget(self, action: #selector(reessayer), for: .touchUpInside)

        panne.axis = .vertical
        panne.alignment = .center
        panne.spacing = 12
        [titre, texte, bouton].forEach { panne.addArrangedSubview($0) }
        panne.isHidden = true
        panne.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(panne)
        NSLayoutConstraint.activate([
            panne.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            panne.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            panne.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 32),
        ])
    }

    @objc private func reessayer() {
        panne.isHidden = true
        webView.isHidden = false
        chargement.startAnimating()
        if webView.url == nil { webView.load(URLRequest(url: Self.accueil)) } else { webView.reload() }
    }

    private func montrerPanne() {
        chargement.stopAnimating()
        webView.isHidden = true
        panne.isHidden = false
    }

    // MARK: - Ouvrir hors de l'app

    static func estInterne(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return true }
        if scheme == "about" || scheme == "blob" || scheme == "data" || scheme == "javascript" { return true }
        guard scheme == "https" || scheme == "http", let host = url.host?.lowercased() else { return false }
        return domainesInternes.contains(host)
    }

    private func ouvrirDehors(_ url: URL) {
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }

    // MARK: - Partager un fichier téléchargé (contrat PDF, export…)

    fileprivate func partager(_ fichier: URL) {
        let feuille = UIActivityViewController(activityItems: [fichier], applicationActivities: nil)
        feuille.popoverPresentationController?.sourceView = view
        feuille.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        present(feuille, animated: true)
    }
}

// MARK: - Navigation

extension WebViewController: WKNavigationDelegate {

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.allow); return }
        if action.shouldPerformDownload { decisionHandler(.download); return }
        // Les cadres intégrés (agenda de réservation, aperçus) restent dans leur page.
        let cadrePrincipal = action.targetFrame?.isMainFrame ?? true
        if !cadrePrincipal && (url.scheme == "https" || url.scheme == "http") { decisionHandler(.allow); return }
        if Self.estInterne(url) { decisionHandler(.allow); return }
        ouvrirDehors(url)              // tel:, sms:, mailto:, WhatsApp, Meet, sites extérieurs
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        chargement.stopAnimating()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        chargement.stopAnimating()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let code = (error as NSError).code
        if code == NSURLErrorCancelled { return }      // navigation remplacée par une autre : normal
        if webView.url == nil || code == NSURLErrorNotConnectedToInternet || code == NSURLErrorTimedOut
            || code == NSURLErrorCannotFindHost || code == NSURLErrorNetworkConnectionLost {
            montrerPanne()
        } else {
            chargement.stopAnimating()
        }
    }

    /// La page a été fermée par iOS (mémoire) : on la recharge plutôt qu'un écran blanc.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}

// MARK: - Fenêtres, alertes, micro

extension WebViewController: WKUIDelegate {

    /// window.open / target="_blank" : une page de Team s'ouvre dans l'app, le reste dehors.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if Self.estInterne(url) { webView.load(action.request) } else { ouvrirDehors(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Annuler", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Annuler", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
        present(a, animated: true)
    }

    /// Micro (Dialer, notes vocales) : iOS demande l'autorisation une seule fois
    /// à la personne ; ensuite, seules les pages de Team peuvent s'en servir.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(Self.domainesInternes.contains(origin.host.lowercased()) ? .grant : .prompt)
    }
}

// MARK: - Téléchargements

extension WebViewController: WKDownloadDelegate {

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dossier = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dossier, withIntermediateDirectories: true)
        let nom = suggestedFilename.isEmpty ? "document" : suggestedFilename
        let cible = dossier.appendingPathComponent(nom)
        telechargements[download] = cible
        completionHandler(cible)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let fichier = telechargements.removeValue(forKey: download) else { return }
        partager(fichier)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        telechargements.removeValue(forKey: download)
        let a = UIAlertController(title: "Téléchargement impossible", message: error.localizedDescription, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default))
        present(a, animated: true)
    }
}
