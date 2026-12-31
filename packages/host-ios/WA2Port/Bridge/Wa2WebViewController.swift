import AVFoundation
import Foundation
import UIKit
import WebKit

/// Full-screen `WKWebView` hosting `@wa2port/ui` on the trimmed Capacitor 8 iOS bridge.
@MainActor
public final class Wa2WebViewController: UIViewController, UIScrollViewDelegate, Wa2ScreenController
{
  public let bridge: CapacitorBridge
  public let schemeHandler: CapacitorSchemeHandler
  public let filesystem: CapacitorFilesystem
  public let assetRoots: Wa2AssetRootResolver
  public let bundledAssets: CapacitorWebAssetResolver
  public let otaManager: VibeOtaManager
  public let otaLaunch: VibeOtaLaunchDecision
  public let otaWatchdog: VibeOtaWatchdog
  public let ota: Wa2PortOtaPlugin
  public private(set) var webView: WKWebView!
  private var immersive = false
  private var isKeyboardVisible = false
  private var isAdjustingScroll = false
  private var isAdjustingZoom = false
  private var orientationMask: UIInterfaceOrientationMask = .all
  private var observers: [NSObjectProtocol] = []

  public init(bundles: [Bundle]? = nil, dataRoot: URL? = nil, otaManager: VibeOtaManager? = nil) {
    var searchBundles = bundles ?? [Bundle.main, Bundle(for: CapacitorBridge.self)]
    if searchBundles.isEmpty { searchBundles = [Bundle.main] }
    let bundled = CapacitorWebAssetResolver(bundles: searchBundles)
    let filesystem: CapacitorFilesystem
    if let fs = try? CapacitorFilesystem(dataRoot: dataRoot) {
      filesystem = fs
    } else {
      filesystem = try! CapacitorFilesystem(
        dataRoot: FileManager.default.temporaryDirectory.appendingPathComponent("WA2Port"))
    }
    let assetRoots = Wa2AssetRootResolver()
    Wa2LegacyMigrator.migrateLegacyAiPackIfNeeded(dataRoot: filesystem.dataRoot)
    let resolvedOtaManager =
      otaManager
      ?? Wa2PortOtaConfig.makeManager(otaRoot: Wa2PortOtaConfig.defaultOtaRoot(dataRoot: dataRoot))
    let launchDecision = resolvedOtaManager.prepareLaunch()
    let schemeAssets: CapacitorWebAssetResolver =
      launchDecision.otaDirectory.map {
        CapacitorWebAssetResolver(roots: [$0], flatFallbackBundles: [])
      } ?? bundled

    self.filesystem = filesystem
    self.assetRoots = assetRoots
    self.bundledAssets = bundled
    self.otaManager = resolvedOtaManager
    self.otaLaunch = launchDecision
    self.otaWatchdog = VibeOtaWatchdog(
      needsConfirmation: launchDecision.needsConfirmation,
      timeoutSeconds: resolvedOtaManager.config.watchdogTimeoutSeconds)
    self.bridge = CapacitorBridge(assets: bundled)
    self.schemeHandler = CapacitorSchemeHandler(
      assets: schemeAssets, dataRoot: filesystem.dataRoot, assetRoots: assetRoots)
    self.ota = Wa2PortOtaPlugin(manager: resolvedOtaManager)
    super.init(nibName: nil, bundle: nil)

    self.ota.onDisarmWatchdog = { [weak self] in
      self?.otaWatchdog.disarm()
    }
    self.ota.onAppReady = {
      guard resolvedOtaManager.tryClaimPassiveSyncWindow() else { return }
      Task.detached(priority: .utility) {
        _ = await resolvedOtaManager.sync()
      }
    }
    self.otaWatchdog.bindRollback(manager: resolvedOtaManager) { [weak self] rb in
      self?.applyOtaRollback(rb)
    }

    let nativePlugin = Wa2NativePlugin(assetRoots: assetRoots, dataRoot: filesystem.dataRoot)
    nativePlugin.screen = self
    bridge.register(FilesystemPlugin(filesystem: filesystem))
    bridge.register(AppPlugin())
    bridge.register(nativePlugin)
    bridge.register(ota)
    bridge.register(Wa2FeedbackPlugin())
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  isolated deinit {
    otaWatchdog.disarm()
    observers.forEach { NotificationCenter.default.removeObserver($0) }
  }

  private func applyOtaRollback(_ rb: VibeOtaRollbackResult) {
    bridge.clearAllPluginListeners()
    schemeHandler.assets =
      rb.targetDirectory.map {
        CapacitorWebAssetResolver(roots: [$0], flatFallbackBundles: [])
      } ?? bundledAssets
    if let url = URL(string: CapacitorServer.serverURL + "/") {
      webView?.load(VibeOtaHostHelpers.makeNoCacheReloadRequest(url: url))
    }
  }

  public override func loadView() {
    let config = bridge.makeConfiguration(schemeHandler: schemeHandler)
    let webView = WKWebView(frame: .zero, configuration: config)
    webView.isOpaque = false
    webView.backgroundColor = .black
    webView.scrollView.backgroundColor = .black
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.scrollView.bounces = false
    webView.scrollView.alwaysBounceVertical = false
    webView.scrollView.alwaysBounceHorizontal = false
    webView.scrollView.bouncesZoom = false
    webView.scrollView.isScrollEnabled = false
    webView.scrollView.minimumZoomScale = 1.0
    webView.scrollView.maximumZoomScale = 1.0
    webView.scrollView.showsVerticalScrollIndicator = false
    webView.scrollView.showsHorizontalScrollIndicator = false
    webView.scrollView.pinchGestureRecognizer?.isEnabled = false
    webView.scrollView.delegate = self
    webView.allowsBackForwardNavigationGestures = false
    webView.allowsLinkPreview = false
    #if DEBUG
      if #available(iOS 16.4, *) { webView.isInspectable = true }
    #endif
    webView.uiDelegate = bridge
    webView.navigationDelegate = bridge
    bridge.webView = webView
    bridge.viewController = self
    self.webView = webView
    view = webView
  }

  public override func viewDidLoad() {
    super.viewDidLoad()
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
    let center = NotificationCenter.default
    observers.append(
      center.addObserver(
        forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated {
          self?.isKeyboardVisible = true
          self?.webView?.scrollView.isScrollEnabled = true
        }
      })
    observers.append(
      center.addObserver(
        forName: UIResponder.keyboardDidHideNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated {
          self?.isKeyboardVisible = false
          self?.webView?.scrollView.isScrollEnabled = false
          self?.resetViewportZoomAndOffset()
        }
      })
    observers.append(
      center.addObserver(
        forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.otaWatchdog.pause() }
      })
    observers.append(
      center.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.otaWatchdog.pause() }
      })
    observers.append(
      center.addObserver(
        forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated {
          self?.resetViewportZoomAndOffset(preserveVerticalOffsetIfKeyboardVisible: true)
          self?.otaWatchdog.armIfNeeded()
        }
      })

    otaWatchdog.armIfNeeded()
    webView.load(URLRequest(url: URL(string: CapacitorServer.serverURL + "/")!))
  }

  // MARK: - UIScrollViewDelegate (Prevent iOS WKWebView input/pinch zoom width drift)

  public func viewForZooming(in scrollView: UIScrollView) -> UIView? {
    nil
  }

  public func scrollViewDidZoom(_ scrollView: UIScrollView) {
    guard !isAdjustingZoom, abs(scrollView.zoomScale - 1.0) > 0.001 else { return }
    isAdjustingZoom = true
    defer { isAdjustingZoom = false }
    scrollView.setZoomScale(1.0, animated: false)
  }

  public func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard !isAdjustingScroll else { return }
    let targetOffset = isKeyboardVisible ? CGPoint(x: 0, y: scrollView.contentOffset.y) : .zero
    guard scrollView.contentOffset != targetOffset else { return }
    isAdjustingScroll = true
    defer { isAdjustingScroll = false }
    scrollView.setContentOffset(targetOffset, animated: false)
  }

  public func resetViewportZoomAndOffset(preserveVerticalOffsetIfKeyboardVisible: Bool = false) {
    guard isViewLoaded, let webView else { return }
    let sv = webView.scrollView
    if abs(sv.zoomScale - 1.0) > 0.001 {
      isAdjustingZoom = true
      sv.setZoomScale(1.0, animated: false)
      isAdjustingZoom = false
    }
    let targetOffset =
      (preserveVerticalOffsetIfKeyboardVisible && isKeyboardVisible)
      ? CGPoint(x: 0, y: sv.contentOffset.y) : .zero
    if sv.contentOffset != targetOffset {
      isAdjustingScroll = true
      sv.setContentOffset(targetOffset, animated: false)
      isAdjustingScroll = false
    }
    syncSafeArea(force: true)
  }

  public override func viewSafeAreaInsetsDidChange() {
    super.viewSafeAreaInsetsDidChange()
    syncSafeArea()
  }

  public override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    if let sv = webView?.scrollView {
      if sv.zoomScale != 1.0 { sv.setZoomScale(1.0, animated: false) }
      if !isKeyboardVisible {
        if sv.contentOffset != .zero { sv.setContentOffset(.zero, animated: false) }
      } else if sv.contentOffset.x != 0 {
        sv.setContentOffset(CGPoint(x: 0, y: sv.contentOffset.y), animated: false)
      }
    }
    syncSafeArea()
  }

  public override func viewWillTransition(
    to size: CGSize, with coordinator: any UIViewControllerTransitionCoordinator
  ) {
    super.viewWillTransition(to: size, with: coordinator)
    coordinator.animate(alongsideTransition: nil) { [weak self] _ in
      self?.resetViewportZoomAndOffset()
    }
  }

  private var lastInsets: UIEdgeInsets?

  public var hardwareSafeAreaInsets: UIEdgeInsets {
    guard let webView else { return .zero }
    let raw = webView.window?.safeAreaInsets ?? webView.safeAreaInsets
    let c = CapacitorBridgeScript.clampedSafeArea(
      top: Double(raw.top), right: Double(raw.right), bottom: Double(raw.bottom),
      left: Double(raw.left))
    return UIEdgeInsets(
      top: CGFloat(c.top), left: CGFloat(c.left), bottom: CGFloat(c.bottom),
      right: CGFloat(c.right))
  }

  public func syncSafeArea(force: Bool = false) {
    guard isViewLoaded, let webView else { return }
    let insets = hardwareSafeAreaInsets
    if !force, insets == lastInsets, !webView.isLoading { return }
    lastInsets = insets
    webView.evaluateJavaScript(
      CapacitorBridgeScript.safeAreaJS(
        top: Double(insets.top), right: Double(insets.right), bottom: Double(insets.bottom),
        left: Double(insets.left)),
      completionHandler: nil)
  }

  // MARK: - Wa2ScreenController

  public override var prefersStatusBarHidden: Bool { immersive }
  public override var prefersHomeIndicatorAutoHidden: Bool { immersive }
  public override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge {
    immersive ? .all : []
  }
  public override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
  public override var supportedInterfaceOrientations: UIInterfaceOrientationMask { orientationMask }

  public func setKeepAwake(_ enabled: Bool) {
    UIApplication.shared.isIdleTimerDisabled = enabled
  }

  public func setOrientationMode(_ mode: String) {
    switch mode.uppercased() {
    case "LANDSCAPE":
      orientationMask = .landscape
    case "AUTO":
      orientationMask = .all
    default:
      orientationMask = .portrait
    }
    setNeedsUpdateOfSupportedInterfaceOrientations()
    if let scene = view.window?.windowScene {
      scene.requestGeometryUpdate(.iOS(interfaceOrientations: orientationMask)) { _ in }
    }
  }

  public func setImmersiveMode(_ enabled: Bool) {
    immersive = enabled
    setNeedsStatusBarAppearanceUpdate()
    setNeedsUpdateOfHomeIndicatorAutoHidden()
    setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
    syncSafeArea(force: true)
  }
}
