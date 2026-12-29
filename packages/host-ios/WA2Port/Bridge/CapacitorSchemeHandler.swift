import Foundation
import WebKit

/// `capacitor://localhost` handler serving:
/// 1. Bundled or verified OTA `www` assets (`CapacitorRoute.asset`), blocking `native-bridge.js`.
/// 2. Game archives at `/_wa2_asset_/<relPath>` (`CapacitorRoute.wa2Asset`) with 64-bit `Int64`
///    HTTP `206 Partial Content` Range streaming (`>4 GB` safe), symlink resolution + strict
///    trailing-slash prefix check against `Documents/wa2` + legacy `wa2port.gameFolderBookmark`.
/// 3. Sandbox data files at `/_capacitor_file_<path>` confined strictly to `dataRoot` (minus
///    `vibe_ota` / `VibeOTA` / `Library/Preferences`) + asset allowlist.
///
/// Security invariants:
/// - Enforces strictly `GET` and `HEAD` (returns `405 Method Not Allowed` otherwise).
/// - NEVER emits `Access-Control-Allow-Origin: *` (strict same-origin `capacitor://localhost`).
@MainActor
public final class CapacitorSchemeHandler: NSObject, WKURLSchemeHandler {
  public var assets: CapacitorWebAssetResolver
  public let dataRoot: URL?
  public let assetRoots: Wa2AssetRootResolver
  private var active: Set<ObjectIdentifier> = []
  private let ioQueue = DispatchQueue(
    label: "com.wa2port.ios.scheme.io", qos: .userInitiated, attributes: .concurrent)
  nonisolated static let chunkSize = 512 * 1024

  public init(
    assets: CapacitorWebAssetResolver,
    dataRoot: URL? = nil,
    assetRoots: Wa2AssetRootResolver = Wa2AssetRootResolver()
  ) {
    self.assets = assets
    self.dataRoot = dataRoot?.standardizedFileURL
    self.assetRoots = assetRoots
    super.init()
  }

  public func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
    let id = ObjectIdentifier(urlSchemeTask)
    active.insert(id)
    guard let url = urlSchemeTask.request.url else {
      respondError(urlSchemeTask, status: 400, message: "Bad Request")
      return
    }
    let method = (urlSchemeTask.request.httpMethod ?? "GET").uppercased()
    guard method == "GET" || method == "HEAD" else {
      send(
        urlSchemeTask, url: url, status: 405,
        headers: [
          "Allow": "GET, HEAD",
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        ],
        body: Data("Method Not Allowed".utf8))
      return
    }

    switch CapacitorRoute.resolve(url) {
    case .asset(let path):
      serveAsset(urlSchemeTask, url: url, path: path, isHead: method == "HEAD")
    case .wa2Asset(let relPath):
      serveWa2Asset(urlSchemeTask, url: url, relativePath: relPath, method: method)
    case .file(let path):
      serveFile(urlSchemeTask, url: url, path: path, method: method)
    case .invalid(let reason):
      respondError(urlSchemeTask, status: 400, message: reason)
    }
  }

  public func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
    active.remove(ObjectIdentifier(urlSchemeTask))
  }

  private func isActive(_ task: any WKURLSchemeTask) -> Bool {
    active.contains(ObjectIdentifier(task))
  }

  private func finish(_ task: any WKURLSchemeTask) {
    guard isActive(task) else { return }
    active.remove(ObjectIdentifier(task))
    task.didFinish()
  }

  private func send(
    _ task: any WKURLSchemeTask, url: URL, status: Int, headers: [String: String], body: Data?
  ) {
    guard isActive(task) else { return }
    var fields = headers
    if let body, fields["Content-Length"] == nil { fields["Content-Length"] = String(body.count) }
    let response = HTTPURLResponse(
      url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields)!
    task.didReceive(response)
    if let body, !body.isEmpty { task.didReceive(body) }
    finish(task)
  }

  private func respondError(_ task: any WKURLSchemeTask, status: Int, message: String) {
    let url = task.request.url ?? URL(string: CapacitorServer.serverURL)!
    send(
      task, url: url, status: status,
      headers: [
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      ],
      body: Data(message.utf8))
  }

  // MARK: - Bundled / OTA web assets

  private func serveAsset(_ task: any WKURLSchemeTask, url: URL, path: String, isHead: Bool) {
    if (path as NSString).lastPathComponent.lowercased() == "native-bridge.js" {
      respondError(task, status: 404, message: "Not Found: \(path)")
      return
    }
    guard let fileURL = assets.resolve(path),
      fileURL.lastPathComponent.lowercased() != "native-bridge.js"
    else {
      respondError(task, status: 404, message: "Not Found: \(path)")
      return
    }
    let box = UncheckedBox(task)
    ioQueue.async { [weak self] in
      let data = try? Data(contentsOf: fileURL, options: .mappedIfSafe)
      DispatchQueue.main.async {
        guard let self else { return }
        guard let data else {
          self.respondError(box.value, status: 500, message: "Unreadable asset: \(path)")
          return
        }
        let headers: [String: String] = [
          "Content-Type": CapacitorMIME.type(forPath: fileURL.path),
          "Content-Length": String(data.count),
          "Cache-Control": "no-cache",
        ]
        self.send(box.value, url: url, status: 200, headers: headers, body: isHead ? nil : data)
      }
    }
  }

  // MARK: - /_wa2_asset_/ Range handler (Int64 offsets >4 GB)

  private func serveWa2Asset(
    _ task: any WKURLSchemeTask, url: URL, relativePath: String, method: String
  ) {
    guard
      let canonicalPath = assetRoots.resolveAllowedAssetFile(
        relativePath: relativePath, dataRoot: dataRoot)
    else {
      respondError(task, status: 403, message: "Forbidden")
      return
    }
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: canonicalPath, isDirectory: &isDir),
      !isDir.boolValue
    else {
      respondError(task, status: 404, message: "Not Found")
      return
    }
    streamFile(
      task, url: url, path: canonicalPath, mimeType: CapacitorMIME.type(forPath: canonicalPath),
      method: method)
  }

  // MARK: - /_capacitor_file_ jailed handler

  public func resolveAllowedServedFilePath(_ path: String) -> String? {
    var roots: [URL] = []
    if let dataRoot { roots.append(dataRoot) }
    roots.append(contentsOf: assetRoots.allowedAssetRoots())
    guard !roots.isEmpty else { return nil }
    let rebased = CapacitorPath.rebaseSandboxPath(path, dataRoot: dataRoot)
    return CapacitorFilesystem.isAllowedServedPath(rebased, dataRoot: dataRoot, allowedRoots: roots)
  }

  private func serveFile(_ task: any WKURLSchemeTask, url: URL, path: String, method: String) {
    guard let canonicalPath = resolveAllowedServedFilePath(path) else {
      respondError(task, status: 403, message: "Forbidden")
      return
    }
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: canonicalPath, isDirectory: &isDir),
      !isDir.boolValue
    else {
      respondError(task, status: 404, message: "Not Found")
      return
    }
    streamFile(
      task, url: url, path: canonicalPath, mimeType: CapacitorMIME.type(forPath: canonicalPath),
      method: method)
  }

  /// Streams a local file with 64-bit `Int64` HTTP `Range` support (no `Access-Control-Allow-Origin: *`).
  private func streamFile(
    _ task: any WKURLSchemeTask, url: URL, path: String, mimeType: String, method: String
  ) {
    let fm = FileManager.default
    guard isActive(task) else { return }
    let size = ((try? fm.attributesOfItem(atPath: path))?[.size] as? NSNumber)?.int64Value ?? 0
    let rangeHeader = task.request.value(forHTTPHeaderField: "Range")
    var headers: [String: String] = [
      "Content-Type": mimeType,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    ]
    let start: Int64
    let length: Int64
    let status: Int
    switch CapacitorRangeRequest.parse(rangeHeader, fileSize: size) {
    case .full:
      start = 0
      length = size
      status = 200
    case .partial(let range):
      start = range.start
      length = range.length
      status = 206
      headers["Content-Range"] = "bytes \(range.start)-\(range.end)/\(size)"
    case .unsatisfiable:
      send(
        task, url: url, status: 416,
        headers: [
          "Content-Range": "bytes */\(size)",
          "Content-Length": "0",
          "Cache-Control": "no-store",
        ],
        body: nil)
      return
    }
    headers["Content-Length"] = String(length)
    guard let handle = FileHandle(forReadingAtPath: path) else {
      respondError(task, status: 403, message: "Forbidden")
      return
    }
    guard isActive(task) else {
      try? handle.close()
      return
    }
    task.didReceive(
      HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    )
    if method == "HEAD" || length == 0 {
      try? handle.close()
      finish(task)
      return
    }
    let box = UncheckedBox(task)
    let handleBox = UncheckedBox(handle)
    ioQueue.async { [weak self] in
      let handle = handleBox.value
      defer { try? handle.close() }
      do {
        try handle.seek(toOffset: UInt64(start))
      } catch {
        DispatchQueue.main.async { self?.finish(box.value) }
        return
      }
      var remaining = length
      while remaining > 0 {
        let count = Int(min(Int64(CapacitorSchemeHandler.chunkSize), remaining))
        let chunk = (try? handle.read(upToCount: count)) ?? nil
        guard let chunk, !chunk.isEmpty else { break }
        remaining -= Int64(chunk.count)
        var keepGoing = true
        DispatchQueue.main.sync {
          MainActor.assumeIsolated {
            guard let self, self.isActive(box.value) else {
              keepGoing = false
              return
            }
            box.value.didReceive(chunk)
          }
        }
        if !keepGoing { return }
      }
      DispatchQueue.main.async { self?.finish(box.value) }
    }
  }
}
