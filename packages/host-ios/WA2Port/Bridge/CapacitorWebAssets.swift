import Foundation

/// The origin the bundled `@wa2port/ui` WebView app is served from.
public enum CapacitorServer {
  public static let scheme = "capacitor"
  public static let host = "localhost"
  public static let serverURL = "capacitor://localhost"
  public static let filePrefix = "/_capacitor_file_"
  public static let contentPrefix = "/_capacitor_content_"
  public static let wa2AssetPrefix = "/_wa2_asset_/"
  public static let wa2AssetBaseURL = "capacitor://localhost/_wa2_asset_/"
}

/// MIME types for bundled web assets and game files served through `capacitor://localhost`.
public enum CapacitorMIME {
  private static let table: [String: String] = [
    "html": "text/html; charset=utf-8",
    "htm": "text/html; charset=utf-8",
    "js": "text/javascript; charset=utf-8",
    "mjs": "text/javascript; charset=utf-8",
    "css": "text/css; charset=utf-8",
    "json": "application/json",
    "map": "application/json",
    "txt": "text/plain; charset=utf-8",
    "tsv": "text/tab-separated-values; charset=utf-8",
    "xml": "application/xml",
    "svg": "image/svg+xml",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
    "webp": "image/webp",
    "bmp": "image/bmp",
    "ico": "image/x-icon",
    "woff": "font/woff",
    "woff2": "font/woff2",
    "ttf": "font/ttf",
    "otf": "font/otf",
    "wasm": "application/wasm",
    "mp4": "video/mp4",
    "wav": "audio/wav",
    "ogg": "audio/ogg",
    "pak": "application/octet-stream",
    "bin": "application/octet-stream",
    "wa2ai": "application/octet-stream",
  ]

  public static func type(forPath path: String) -> String {
    let ext = (path as NSString).pathExtension.lowercased()
    return table[ext] ?? "application/octet-stream"
  }
}

/// A satisfiable inclusive byte range `start...end` of a file (64-bit `Int64`, >4 GB safe).
public struct CapacitorByteRange: Equatable, Sendable {
  public let start: Int64
  public let end: Int64
  public var length: Int64 { end - start + 1 }

  public init(start: Int64, end: Int64) {
    self.start = start
    self.end = end
  }
}

/// Parsed HTTP `Range` request header (RFC 9110 §14.2, first range only, 64-bit `Int64`).
public enum CapacitorRangeRequest: Equatable, Sendable {
  case full
  case partial(CapacitorByteRange)
  case unsatisfiable

  public static func parse(_ header: String?, fileSize: Int64) -> CapacitorRangeRequest {
    guard let header = header?.trimmingCharacters(in: .whitespaces), !header.isEmpty else {
      return .full
    }
    let lower = header.lowercased()
    guard lower.hasPrefix("bytes=") else { return .full }
    let spec =
      header.dropFirst("bytes=".count).split(separator: ",").first.map(String.init)?
      .trimmingCharacters(in: .whitespaces) ?? ""
    guard let dash = spec.firstIndex(of: "-") else { return .full }
    let startText = spec[spec.startIndex..<dash].trimmingCharacters(in: .whitespaces)
    let endText = spec[spec.index(after: dash)...].trimmingCharacters(in: .whitespaces)
    if startText.isEmpty {
      guard let suffix = Int64(endText), suffix > 0 else {
        return endText.isEmpty ? .full : .unsatisfiable
      }
      guard fileSize > 0 else { return .unsatisfiable }
      let start = max(0, fileSize - suffix)
      return .partial(CapacitorByteRange(start: start, end: fileSize - 1))
    }
    guard let start = Int64(startText), start >= 0 else { return .full }
    guard start < fileSize else { return .unsatisfiable }
    var end = fileSize - 1
    if !endText.isEmpty {
      guard let requested = Int64(endText) else { return .full }
      guard requested >= start else { return .unsatisfiable }
      end = min(requested, fileSize - 1)
    }
    return .partial(CapacitorByteRange(start: start, end: end))
  }
}

/// What a `capacitor://localhost/...` request refers to.
public enum CapacitorRoute: Equatable, Sendable {
  /// A bundled web asset path relative to the `www` root.
  case asset(String)
  /// A WA2 game asset path relative to the native-resolved game folder (`/_wa2_asset_/<relPath>`).
  case wa2Asset(String)
  /// An absolute local sandbox path (`/_capacitor_file_<path>`).
  case file(String)
  /// Unsupported / malformed request.
  case invalid(String)

  public static func resolve(_ url: URL) -> CapacitorRoute {
    let (rawPath, _) = rawPathAndQuery(url)
    let decodedRaw = CapacitorPath.lenientPercentDecode(rawPath)

    if rawPath.hasPrefix(CapacitorServer.wa2AssetPrefix)
      || decodedRaw.hasPrefix(CapacitorServer.wa2AssetPrefix)
    {
      let subRaw =
        rawPath.hasPrefix(CapacitorServer.wa2AssetPrefix)
        ? String(rawPath.dropFirst(CapacitorServer.wa2AssetPrefix.count))
        : String(decodedRaw.dropFirst(CapacitorServer.wa2AssetPrefix.count))
      let decoded = CapacitorPath.lenientPercentDecode(subRaw)
      guard !decoded.isEmpty,
        !CapacitorFilesystem.hasUnsafePathSyntax(subRaw),
        !CapacitorFilesystem.hasUnsafePathSyntax(decoded)
      else {
        return .invalid("invalid asset path")
      }
      var rel = decoded
      while rel.hasPrefix("/") { rel.removeFirst() }
      guard !rel.isEmpty else { return .invalid("empty asset path") }
      return .wa2Asset(rel)
    }

    if rawPath.hasPrefix(CapacitorServer.filePrefix) {
      let encoded = String(rawPath.dropFirst(CapacitorServer.filePrefix.count))
      let decoded = CapacitorPath.lenientPercentDecode(encoded)
      guard decoded.hasPrefix("/"),
        !CapacitorFilesystem.hasUnsafePathSyntax(encoded),
        !CapacitorFilesystem.hasUnsafePathSyntax(decoded)
      else { return .invalid("invalid file path") }
      return .file(CapacitorPath.rebaseSandboxPath(decoded))
    }

    if rawPath.hasPrefix(CapacitorServer.contentPrefix) {
      return .invalid("content:// URIs are Android-only")
    }

    var relative = decodedRaw
    while relative.hasPrefix("/") { relative.removeFirst() }
    if relative.isEmpty { relative = "index.html" }
    if CapacitorFilesystem.hasUnsafePathSyntax(rawPath)
      || CapacitorFilesystem.hasUnsafePathSyntax(relative)
    {
      return .invalid("path traversal")
    }
    return .asset(relative)
  }

  static func rawPathAndQuery(_ url: URL) -> (String, String?) {
    if let components = URLComponents(url: url, resolvingAgainstBaseURL: false) {
      return (components.percentEncodedPath, components.percentEncodedQuery)
    }
    var rest = url.absoluteString
    if let schemeEnd = rest.range(of: "://") {
      rest = String(rest[schemeEnd.upperBound...])
      rest = rest.firstIndex(of: "/").map { String(rest[$0...]) } ?? "/"
    }
    if let hash = rest.firstIndex(of: "#") { rest = String(rest[..<hash]) }
    guard let q = rest.firstIndex(of: "?") else { return (rest, nil) }
    return (String(rest[..<q]), String(rest[rest.index(after: q)...]))
  }
}

/// Finds bundled `www` assets (`www/…`, `Resources/www/…`, or flat in the bundle root).
public struct CapacitorWebAssetResolver: Sendable {
  public let roots: [URL]
  private let flatFallbackBundles: [URL]

  public init(roots: [URL], flatFallbackBundles: [URL] = []) {
    self.roots = roots
    self.flatFallbackBundles = flatFallbackBundles
  }

  public init(bundles: [Bundle]) {
    var roots: [URL] = []
    var flat: [URL] = []
    let fm = FileManager.default
    for bundle in bundles {
      guard let base = bundle.resourceURL else { continue }
      for sub in ["www", "Resources/www", "public"] {
        let dir = base.appendingPathComponent(sub, isDirectory: true)
        if fm.fileExists(atPath: dir.appendingPathComponent("index.html").path),
          !roots.contains(dir)
        {
          roots.append(dir)
        }
      }
      if !flat.contains(base) { flat.append(base) }
    }
    self.init(roots: roots, flatFallbackBundles: flat)
  }

  public func url(for relativePath: String) -> URL? {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    for root in roots {
      let candidate = root.appendingPathComponent(relativePath)
      if fm.fileExists(atPath: candidate.path, isDirectory: &isDir), !isDir.boolValue {
        return candidate
      }
    }
    // Never fall back to scanning flat bundle roots (Info.plist, embedded.mobileprovision, etc.)
    // when a `www` root directory is present.
    guard roots.isEmpty else { return nil }
    let name = (relativePath as NSString).lastPathComponent
    for base in flatFallbackBundles {
      for candidate in [
        base.appendingPathComponent(relativePath), base.appendingPathComponent(name),
      ] {
        if fm.fileExists(atPath: candidate.path, isDirectory: &isDir), !isDir.boolValue {
          return candidate
        }
      }
    }
    return nil
  }

  public func resolve(_ relativePath: String) -> URL? {
    if let url = url(for: relativePath) { return url }
    if (relativePath as NSString).pathExtension.isEmpty { return url(for: "index.html") }
    return nil
  }

  public func nativeBridgeURL() -> URL? {
    let fm = FileManager.default
    var candidates: [URL] = []
    for root in roots {
      candidates.append(root.deletingLastPathComponent().appendingPathComponent("native-bridge.js"))
      candidates.append(root.appendingPathComponent("native-bridge.js"))
    }
    for base in flatFallbackBundles {
      candidates.append(base.appendingPathComponent("native-bridge.js"))
      candidates.append(base.appendingPathComponent("Resources/native-bridge.js"))
    }
    return candidates.first { fm.fileExists(atPath: $0.path) }
  }
}

/// Converts between JS-facing `file://` URIs / absolute paths and local file URLs.
public enum CapacitorPath {
  public static func lenientPercentDecode(_ s: String) -> String {
    guard s.contains("%") else { return s }
    let bytes = Array(s.utf8)
    var out: [UInt8] = []
    out.reserveCapacity(bytes.count)
    func hex(_ b: UInt8) -> UInt8? {
      switch b {
      case 0x30...0x39: return b - 0x30
      case 0x41...0x46: return b - 0x41 + 10
      case 0x61...0x66: return b - 0x61 + 10
      default: return nil
      }
    }
    var i = 0
    while i < bytes.count {
      if bytes[i] == 0x25, i + 2 < bytes.count, let hi = hex(bytes[i + 1]),
        let lo = hex(bytes[i + 2])
      {
        out.append(hi << 4 | lo)
        i += 3
      } else {
        out.append(bytes[i])
        i += 1
      }
    }
    return String(decoding: out, as: UTF8.self)
  }

  public static func fileURI(_ url: URL) -> String {
    "file://" + url.standardizedFileURL.path
  }

  /// Preserves legacy iOS v1.4.33 storage directory (`Application Support/WA2Port`).
  static let dataRootName = "WA2Port"
  static let containerMarker = "/Containers/Data/Application/"

  private final class RootRegistry: @unchecked Sendable {
    let lock = NSLock()
    var roots: [String] = []
  }
  private static let registry = RootRegistry()

  public static func registerDataRoot(_ url: URL) {
    let path = url.standardizedFileURL.path
    registry.lock.lock()
    defer { registry.lock.unlock() }
    registry.roots.removeAll { $0 == path }
    registry.roots.insert(path, at: 0)
    if registry.roots.count > 8 { registry.roots.removeLast() }
  }

  static var registeredDataRoots: [String] {
    registry.lock.lock()
    defer { registry.lock.unlock() }
    return registry.roots
  }

  public static func rebaseSandboxPath(_ path: String, dataRoot: URL? = nil) -> String {
    let fm = FileManager.default
    guard path.hasPrefix("/"), !fm.fileExists(atPath: path) else { return path }
    var candidates: [(String, String)] = []
    func appendCandidate(_ root: String, _ suffix: Substring, staleRoot: String) {
      var base = root
      while base.count > 1, base.hasSuffix("/") { base.removeLast() }
      let candidate = base + suffix
      guard candidate != path, base != staleRoot, !fm.fileExists(atPath: staleRoot),
        !candidates.contains(where: { $0.0 == candidate })
      else { return }
      candidates.append((candidate, base))
    }
    let marker = "/" + dataRootName
    var searchStart = path.startIndex
    while let r = path.range(of: marker, range: searchStart..<path.endIndex) {
      let suffix = path[r.upperBound...]
      if suffix.isEmpty || suffix.hasPrefix("/") {
        let staleRoot = String(path[..<r.upperBound])
        var roots: [String] = []
        if let dataRoot { roots.append(dataRoot.standardizedFileURL.path) }
        roots += registeredDataRoots
        if let def = try? CapacitorFilesystem.defaultDataRoot() {
          roots.append(def.standardizedFileURL.path)
        }
        for root in roots { appendCandidate(root, suffix, staleRoot: staleRoot) }
        break
      }
      searchStart = r.upperBound
    }
    if let r = path.range(of: containerMarker) {
      let afterUUID = path[r.upperBound...]
      if let slash = afterUUID.firstIndex(of: "/") {
        let staleRoot = String(path[..<slash])
        let home = (NSHomeDirectory() as NSString).standardizingPath
        if home.contains(containerMarker) || fm.fileExists(atPath: home) {
          appendCandidate(home, afterUUID[slash...], staleRoot: staleRoot)
        }
      }
    }
    for (candidate, _) in candidates where fm.fileExists(atPath: candidate) {
      return candidate
    }
    for (candidate, currentRoot) in candidates where fm.fileExists(atPath: currentRoot) {
      return candidate
    }
    return path
  }

  public static func localPath(_ raw: String, dataRoot: URL? = nil) -> String? {
    var path = raw
    if path.lowercased().hasPrefix("file://") {
      path = String(path.dropFirst("file://".count))
      if !path.hasPrefix("/"), let slash = path.firstIndex(of: "/") {
        path = String(path[slash...])
      }
    } else if path.lowercased().hasPrefix("file:/") {
      path = String(path.dropFirst("file:".count))
    }
    guard path.hasPrefix("/") else { return nil }
    let fm = FileManager.default
    if fm.fileExists(atPath: path) { return path }
    if path.contains("%"), let decoded = path.removingPercentEncoding, decoded != path {
      func parent(_ p: String) -> String { (p as NSString).deletingLastPathComponent }
      let decodedExists = fm.fileExists(atPath: decoded)
      let onlyDecodedParentExists =
        !fm.fileExists(atPath: parent(path)) && fm.fileExists(atPath: parent(decoded))
      if decodedExists || onlyDecodedParentExists {
        return decoded
      }
      let rebasedDecoded = rebaseSandboxPath(decoded, dataRoot: dataRoot)
      if rebasedDecoded != decoded, fm.fileExists(atPath: rebasedDecoded) {
        return rebasedDecoded
      }
    }
    return rebaseSandboxPath(path, dataRoot: dataRoot)
  }
}
