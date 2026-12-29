import AuthenticationServices
import Foundation
import Security
import UIKit
import UniformTypeIdentifiers

@MainActor
public protocol Wa2ScreenController: AnyObject {
  func setKeepAwake(_ enabled: Bool)
  func setOrientationMode(_ mode: String)
  func setImmersiveMode(_ enabled: Bool)
}

/// Exact 15-method `Wa2Native` Capacitor plugin on iOS:
/// `importGameFolder, getResourceRoot, listResources, setKeepAwake, setOrientation, setImmersive,
/// authSession, secureGet, secureSet, secureRemove, legacyExport, markLegacyMigrated, httpRequest,
/// downloadFile, cancelDownload`.
///
/// NEVER logs arguments or return payloads of secret, auth, or HTTP methods.
@MainActor
public final class Wa2NativePlugin: CapacitorPlugin {
  nonisolated private static let folderImportTransferId = "game-folder-import"

  public let assetRoots: Wa2AssetRootResolver
  public let dataRoot: URL
  public let keychain: Wa2KeychainStore
  public let httpClient: Wa2HttpSessionClient
  public weak var screen: (any Wa2ScreenController)?

  private let ioQueue = DispatchQueue(label: "com.wa2port.ios.native", qos: .userInitiated)
  private var activeAuthSession: ASWebAuthenticationSession?
  private var activeAuthAnchor: AuthPresentationAnchor?
  private var activeFolderPickerDelegate: FolderPickerDelegate?
  private let folderImportCancelFlag = CancelFlag()

  public init(
    assetRoots: Wa2AssetRootResolver,
    dataRoot: URL,
    keychain: Wa2KeychainStore = Wa2KeychainStore(),
    httpClient: Wa2HttpSessionClient = Wa2HttpSessionClient()
  ) {
    self.assetRoots = assetRoots
    self.dataRoot = dataRoot
    self.keychain = keychain
    self.httpClient = httpClient
    super.init(pluginId: "Wa2Native")
  }

  public override var promiseMethods: [String] {
    [
      "importGameFolder",
      "getResourceRoot",
      "listResources",
      "setKeepAwake",
      "setOrientation",
      "setImmersive",
      "authSession",
      "secureGet",
      "secureSet",
      "secureRemove",
      "legacyExport",
      "markLegacyMigrated",
      "httpRequest",
      "downloadFile",
      "cancelDownload",
    ]
  }

  public override func handle(_ call: CapacitorPluginCall) {
    switch call.methodName {
    case "importGameFolder":
      handleImportGameFolder(call)

    case "getResourceRoot":
      let resolver = assetRoots
      call.runAsync(on: ioQueue) {
        Self.resourceRootDict(resolver.resolveActiveRoot(refresh: true))
      }

    case "listResources":
      let subdir = call.string("subdir")
      let resolver = assetRoots
      let rootData = dataRoot
      call.runAsync(on: ioQueue) {
        let items = try resolver.listResources(subdir: subdir, dataRoot: rootData)
        let entries: [[String: Any]] = items.map { item in
          [
            "name": item.name,
            "lowerName": item.lowerName,
            "isDirectory": item.isDirectory,
            "size": item.size,
          ]
        }
        return ["entries": entries]
      }

    case "setKeepAwake":
      let enabled = call.bool("enabled") ?? false
      screen?.setKeepAwake(enabled)
      call.resolve()

    case "setOrientation":
      let mode = call.string("mode") ?? "PORTRAIT"
      screen?.setOrientationMode(mode)
      call.resolve()

    case "setImmersive":
      let enabled = call.bool("enabled") ?? false
      screen?.setImmersiveMode(enabled)
      call.resolve()

    case "authSession":
      handleAuthSession(call)

    case "secureGet":
      guard let key = call.string("key"), !key.isEmpty else {
        call.reject("key is required", code: "INVALID_ARGUMENT")
        return
      }
      let store = keychain
      call.runAsync(on: ioQueue) {
        let value = store.get(key)
        return ["value": value ?? NSNull()]
      }

    case "secureSet":
      guard let key = call.string("key"), !key.isEmpty, let value = call.string("value") else {
        call.reject("key and value are required", code: "INVALID_ARGUMENT")
        return
      }
      let store = keychain
      call.runAsync(on: ioQueue) {
        try store.set(key, value: value)
        return [:]
      }

    case "secureRemove":
      guard let key = call.string("key"), !key.isEmpty else {
        call.reject("key is required", code: "INVALID_ARGUMENT")
        return
      }
      let store = keychain
      call.runAsync(on: ioQueue) {
        store.remove(key)
        return [:]
      }

    case "legacyExport":
      let rootData = dataRoot
      let resolver = assetRoots
      call.runAsync(on: ioQueue) {
        Wa2LegacyMigrator.legacyExport(dataRoot: rootData, assetRoots: resolver)
      }

    case "markLegacyMigrated":
      let rootData = dataRoot
      call.runAsync(on: ioQueue) {
        Wa2LegacyMigrator.markLegacyMigrated(dataRoot: rootData)
        return [:]
      }

    case "httpRequest":
      handleHttpRequest(call)

    case "downloadFile":
      handleDownloadFile(call)

    case "cancelDownload":
      let transferId = (call.string("transferId") ?? "").trimmingCharacters(in: .whitespaces)
      var cancelled = false
      if transferId == Self.folderImportTransferId {
        folderImportCancelFlag.set(true)
        cancelled = true
      } else if !transferId.isEmpty {
        cancelled = httpClient.cancelDownload(transferId: transferId)
      }
      call.resolve(["cancelled": cancelled])

    default:
      call.unimplemented()
    }
  }

  // MARK: - importGameFolder (UIDocumentPicker -> bookmark / Documents/wa2 w/ progress + PAK verify)

  private func handleImportGameFolder(_ call: CapacitorPluginCall) {
    guard let presenter = bridge?.presentingViewController() else {
      call.reject("No active view controller to present document picker", code: "UNAVAILABLE")
      return
    }
    folderImportCancelFlag.set(false)
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.folder])
    picker.allowsMultipleSelection = false

    let delegate = FolderPickerDelegate(
      onPick: { [weak self] pickedURL in
        guard let self else { return }
        self.activeFolderPickerDelegate = nil
        self.processPickedGameFolder(pickedURL, call: call)
      },
      onCancel: { [weak self] in
        guard let self else { return }
        self.activeFolderPickerDelegate = nil
        self.emitImportProgress(
          phase: "cancelled", currentFile: "", filesDone: 0, filesTotal: 0, bytesDone: 0,
          bytesTotal: 0)
        call.resolve(Self.resourceRootDict(nil))
      }
    )
    activeFolderPickerDelegate = delegate
    picker.delegate = delegate
    presenter.present(picker, animated: true)
  }

  private func processPickedGameFolder(_ pickedURL: URL, call: CapacitorPluginCall) {
    let resolver = assetRoots
    let cancelFlag = folderImportCancelFlag
    let emit: @Sendable (String, String, Int, Int, Int64, Int64) -> Void = {
      [weak self] phase, currentFile, filesDone, filesTotal, bytesDone, bytesTotal in
      self?.emitImportProgress(
        phase: phase, currentFile: currentFile, filesDone: filesDone, filesTotal: filesTotal,
        bytesDone: bytesDone, bytesTotal: bytesTotal)
    }

    call.runAsync(on: ioQueue) {
      let scoped = pickedURL.startAccessingSecurityScopedResource()
      defer { if scoped { pickedURL.stopAccessingSecurityScopedResource() } }

      emit("scanning", "", 0, 0, 0, 0)

      // 1. Validate that the picked folder actually contains required WA2 PAK archives.
      guard Self.containsRequiredPak(pickedURL) else {
        throw CapacitorPluginError(
          "Selected folder is missing required WA2 archives (script.pak / ck-gal.pak)",
          code: "INVALID_GAME_FOLDER")
      }

      // 2. Prefer zero-copy persistent security-scoped bookmark when the provider supports it.
      if resolver.rememberBookmark(for: pickedURL), let active = resolver.resolveActiveRoot() {
        emit("verifying", active.displayLabel, 1, 1, 0, 0)
        emit("done", active.displayLabel, 1, 1, 0, 0)
        return Self.resourceRootDict(active)
      }

      // 3. Fallback for ephemeral providers: resumable `.part` copy into `Documents/wa2`.
      let destRoot = Wa2AssetRootResolver.documentsGameDir
      try Self.copyFolderResumably(
        from: pickedURL, to: destRoot, cancelFlag: cancelFlag, emit: emit)
      resolver.invalidateCache()
      emit("verifying", "Documents/wa2", 1, 1, 0, 0)
      guard Self.containsRequiredPak(destRoot) else {
        throw CapacitorPluginError(
          "Imported folder is missing required WA2 archives (script.pak / ck-gal.pak)",
          code: "INVALID_GAME_FOLDER")
      }
      emit("done", "Documents/wa2", 1, 1, 0, 0)
      return Self.resourceRootDict(resolver.resolveActiveRoot(refresh: true))
    }
  }

  nonisolated private static func containsRequiredPak(_ dir: URL) -> Bool {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else {
      return false
    }
    return names.contains { name in
      let l = name.lowercased()
      return l == "script.pak" || l == "ck-gal.pak"
    }
  }

  nonisolated private static func shouldSkipImportName(_ name: String) -> Bool {
    let lower = name.lowercased()
    return lower.hasSuffix(".exe") || lower.hasSuffix(".chm") || lower.hasSuffix(".dll")
      || lower.hasSuffix(".part")
  }

  nonisolated private static func copyFolderResumably(
    from srcRoot: URL,
    to destRoot: URL,
    cancelFlag: CancelFlag,
    emit: @Sendable (String, String, Int, Int, Int64, Int64) -> Void
  ) throws {
    let fm = FileManager.default
    try fm.createDirectory(at: destRoot, withIntermediateDirectories: true)

    let canonicalSrcRoot = srcRoot.resolvingSymlinksInPath().standardizedFileURL
    var srcPrefix = canonicalSrcRoot.path
    if !srcPrefix.hasSuffix("/") { srcPrefix += "/" }

    var entries: [(src: URL, rel: String, size: Int64)] = []
    if let enumerator = fm.enumerator(
      at: canonicalSrcRoot,
      includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey],
      options: [.skipsHiddenFiles])
    {
      while let item = enumerator.nextObject() as? URL {
        if cancelFlag.isSet {
          emit("cancelled", "", 0, 0, 0, 0)
          throw CapacitorPluginError("Import cancelled", code: "CANCELLED")
        }
        let values = try? item.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values?.isRegularFile == true else { continue }
        guard !shouldSkipImportName(item.lastPathComponent) else { continue }
        let canonicalItemPath = item.resolvingSymlinksInPath().standardizedFileURL.path
        guard canonicalItemPath.hasPrefix(srcPrefix) else { continue }
        let rel = String(canonicalItemPath.dropFirst(srcPrefix.count))
        guard !rel.isEmpty, !rel.contains(".."), !rel.hasPrefix("/") else { continue }
        let size = Int64(values?.fileSize ?? 0)
        entries.append((item, rel, size))
      }
    }

    let totalBytes = entries.reduce(Int64(0)) { $0 + $1.size }
    let totalFiles = entries.count
    var doneBytes: Int64 = 0
    var lastEmit: CFAbsoluteTime = 0

    for (idx, entry) in entries.enumerated() {
      if cancelFlag.isSet {
        emit("cancelled", entry.rel, idx, totalFiles, doneBytes, totalBytes)
        throw CapacitorPluginError("Import cancelled", code: "CANCELLED")
      }
      let target = destRoot.appendingPathComponent(entry.rel)
      try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
      if fm.fileExists(atPath: target.path),
        let attrs = try? fm.attributesOfItem(atPath: target.path),
        let existingLen = (attrs[.size] as? NSNumber)?.int64Value,
        existingLen == entry.size
      {
        doneBytes += entry.size
        continue
      }

      let partURL = target.deletingLastPathComponent().appendingPathComponent(
        target.lastPathComponent + ".part")
      var offset: Int64 = 0
      if fm.fileExists(atPath: partURL.path),
        let attrs = try? fm.attributesOfItem(atPath: partURL.path),
        let partLen = (attrs[.size] as? NSNumber)?.int64Value,
        partLen > 0, partLen <= entry.size
      {
        offset = partLen
      } else {
        try? fm.removeItem(at: partURL)
        fm.createFile(atPath: partURL.path, contents: nil)
      }
      doneBytes += offset

      let reader = try FileHandle(forReadingFrom: entry.src)
      defer { try? reader.close() }
      if offset > 0 { try reader.seek(toOffset: UInt64(offset)) }

      let writer = try FileHandle(forWritingTo: partURL)
      defer { try? writer.close() }
      try writer.seekToEnd()

      while true {
        if cancelFlag.isSet {
          emit("cancelled", entry.rel, idx, totalFiles, doneBytes, totalBytes)
          throw CapacitorPluginError("Import cancelled", code: "CANCELLED")
        }
        let chunk = try reader.read(upToCount: 512 * 1024)
        guard let chunk, !chunk.isEmpty else { break }
        try writer.write(contentsOf: chunk)
        doneBytes += Int64(chunk.count)
        let now = CFAbsoluteTimeGetCurrent()
        if now - lastEmit >= 0.1 {
          lastEmit = now
          emit("copying", entry.rel, idx, totalFiles, doneBytes, totalBytes)
        }
      }
      try writer.synchronize()

      if fm.fileExists(atPath: target.path) {
        _ = try fm.replaceItemAt(target, withItemAt: partURL)
      } else {
        try fm.moveItem(at: partURL, to: target)
      }
    }
  }

  nonisolated private func emitImportProgress(
    phase: String,
    currentFile: String,
    filesDone: Int,
    filesTotal: Int,
    bytesDone: Int64,
    bytesTotal: Int64
  ) {
    notifyListeners(
      "importProgress",
      data: [
        "transferId": Self.folderImportTransferId,
        "phase": phase,
        "currentFile": currentFile,
        "filesDone": filesDone,
        "filesTotal": filesTotal,
        "bytesDone": bytesDone,
        "bytesTotal": bytesTotal,
      ])
  }

  // MARK: - authSession (ASWebAuthenticationSession)

  private func handleAuthSession(_ call: CapacitorPluginCall) {
    guard let rawUrl = call.string("url"), let callbackScheme = call.string("callbackScheme"),
      !callbackScheme.trimmingCharacters(in: .whitespaces).isEmpty
    else {
      call.reject("url and callbackScheme are required", code: "INVALID_ARGUMENT")
      return
    }
    let url: URL
    do {
      url = try Wa2HttpPolicy.validateURL(rawUrl)
    } catch {
      call.reject(error)
      return
    }

    let window =
      bridge?.viewController?.view.window
      ?? bridge?.webView?.window
      ?? UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .flatMap(\.windows)
        .first(where: \.isKeyWindow)
      ?? ASPresentationAnchor()

    let anchor = AuthPresentationAnchor(window: window)
    let session = ASWebAuthenticationSession(
      url: url,
      callbackURLScheme: callbackScheme.trimmingCharacters(in: .whitespaces)
    ) { [weak self] callbackURL, error in
      Task { @MainActor in
        self?.activeAuthSession = nil
        self?.activeAuthAnchor = nil
        if let callbackURL {
          // Never log callbackURL (contains OAuth authorization code).
          call.resolve(["callbackUrl": callbackURL.absoluteString])
          return
        }
        if let authErr = error as? ASWebAuthenticationSessionError,
          authErr.code == .canceledLogin
        {
          call.reject("Google sign-in was cancelled", code: "CANCELLED")
          return
        }
        let safeMsg = VibeLogRedactor.redact(
          error?.localizedDescription ?? "Authentication session failed")
        call.reject(safeMsg, code: "AUTH_ERROR")
      }
    }
    session.presentationContextProvider = anchor
    session.prefersEphemeralWebBrowserSession = false

    activeAuthAnchor = anchor
    activeAuthSession = session
    if !session.start() {
      activeAuthSession = nil
      activeAuthAnchor = nil
      call.reject("Failed to start authentication session", code: "AUTH_ERROR")
    }
  }

  // MARK: - httpRequest & downloadFile

  private func handleHttpRequest(_ call: CapacitorPluginCall) {
    let method = call.string("method") ?? "GET"
    guard let rawUrl = call.string("url") else {
      call.reject("url is required", code: "INVALID_ARGUMENT")
      return
    }
    let headers = parseHeaders(call.options["headers"])
    let bodyBase64 = call.string("bodyBase64")
    let followRedirects = call.bool("followRedirects") ?? false
    let timeoutMs = Wa2HttpPolicy.clampTimeoutMs(
      call.int("timeoutMs") ?? Wa2HttpPolicy.defaultTimeoutMs)
    let maxBytes = Wa2HttpPolicy.clampMaxResponseBytes(
      call.int("maxResponseBytes") ?? Wa2HttpPolicy.defaultMaxResponseBytes)
    let client = httpClient

    Task.detached(priority: .userInitiated) {
      do {
        let bodyData: Data?
        if let bodyBase64 {
          bodyData = try CapacitorFilesystem.decodeBase64(bodyBase64)
        } else {
          bodyData = nil
        }
        let res = try await client.executeRequest(
          method: method,
          rawUrl: rawUrl,
          headers: headers,
          bodyBytes: bodyData,
          followRedirects: followRedirects,
          timeoutMs: timeoutMs,
          maxResponseBytes: maxBytes
        )
        call.resolve([
          "status": res.status,
          "headers": res.headers,
          "bodyBase64": res.bodyBytes.base64EncodedString(),
        ])
      } catch {
        call.reject(error)
      }
    }
  }

  private func handleDownloadFile(_ call: CapacitorPluginCall) {
    guard let transferId = call.string("transferId")?.trimmingCharacters(in: .whitespaces),
      !transferId.isEmpty,
      let rawUrl = call.string("url")?.trimmingCharacters(in: .whitespaces), !rawUrl.isEmpty,
      let destRelPath = call.string("destRelPath")?.trimmingCharacters(in: .whitespaces),
      !destRelPath.isEmpty
    else {
      call.reject("transferId, url, and destRelPath are required", code: "INVALID_ARGUMENT")
      return
    }

    let resume = call.bool("resume") ?? true
    let expectedSize = Int64(call.double("expectedSize") ?? -1)
    let sha256 = call.string("sha256")
    let headers = parseHeaders(call.options["headers"])
    let client = httpClient
    let rootData = dataRoot

    // Strictly jail destRelPath inside `dataRoot` minus `vibe_ota`.
    let destURL: URL
    do {
      let fs = try CapacitorFilesystem(dataRoot: rootData)
      destURL = try fs.resolve(path: destRelPath, directory: "DATA")
    } catch {
      call.reject(error)
      return
    }

    Task.detached(priority: .userInitiated) { [weak self] in
      let weakPlugin = self
      do {
        let result = try await client.downloadFile(
          transferId: transferId,
          rawUrl: rawUrl,
          destURL: destURL,
          resume: resume,
          expectedSize: expectedSize,
          expectedSha256: sha256,
          headers: headers,
          onProgress: { bytes, totalBytes in
            weakPlugin?.notifyListeners(
              "downloadProgress",
              data: [
                "transferId": transferId,
                "bytes": bytes,
                "totalBytes": totalBytes,
              ])
          }
        )
        call.resolve([
          "size": result.size,
          "sha256": result.sha256,
        ])
      } catch {
        call.reject(error)
      }
    }
  }

  // MARK: - Helpers

  nonisolated private static func resourceRootDict(_ root: Wa2AssetRootResolver.ResolvedRoot?)
    -> [String: Any]
  {
    if let root {
      return [
        "available": true,
        "displayLabel": root.displayLabel,
        "baseUrl": CapacitorServer.wa2AssetBaseURL,
        "source": root.source,
      ]
    }
    return [
      "available": false,
      "displayLabel": NSNull(),
      "baseUrl": NSNull(),
      "source": "none",
    ]
  }

  private func parseHeaders(_ raw: Any?) -> [String: String] {
    guard let dict = raw as? [String: Any] else { return [:] }
    var out: [String: String] = [:]
    for (k, v) in dict {
      if let s = v as? String {
        out[k] = s
      } else if let n = v as? NSNumber {
        out[k] = n.stringValue
      }
    }
    return out
  }

  // MARK: - Helper Delegates

  private final class CancelFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false

    var isSet: Bool { lock.withLock { value } }
    func set(_ next: Bool) { lock.withLock { value = next } }
  }

  @MainActor
  private final class AuthPresentationAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let window: ASPresentationAnchor

    init(window: ASPresentationAnchor) {
      self.window = window
      super.init()
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
      window
    }
  }

  @MainActor
  private final class FolderPickerDelegate: NSObject, UIDocumentPickerDelegate {
    private let onPick: (URL) -> Void
    private let onCancel: () -> Void

    init(onPick: @escaping (URL) -> Void, onCancel: @escaping () -> Void) {
      self.onPick = onPick
      self.onCancel = onCancel
      super.init()
    }

    func documentPicker(
      _ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]
    ) {
      if let first = urls.first {
        onPick(first)
      } else {
        onCancel()
      }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
      onCancel()
    }
  }
}
