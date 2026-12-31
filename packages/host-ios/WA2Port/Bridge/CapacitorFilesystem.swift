import Foundation
import Darwin

/// A plugin call failure surfaced to JS as `CapacitorException { message, code }`.
public struct CapacitorPluginError: Error, Equatable, Sendable, CustomStringConvertible {
  public let message: String
  public let code: String?

  public init(_ message: String, code: String? = nil) {
    self.message = message
    self.code = code
  }

  public static func unimplemented(_ what: String) -> CapacitorPluginError {
    CapacitorPluginError("\(what) is not implemented on ios", code: "UNIMPLEMENTED")
  }

  public var description: String { code.map { "\(message) (\($0))" } ?? message }
}

/// Confined iOS `Filesystem` plugin mounted at `<ApplicationSupport>/WA2Port` (preserving v1.4.33
/// saves, `system.json`, and `sync_state*.json` in place) while unconditionally denying `vibe_ota`,
/// `VibeOTA`, `Library/Preferences`, traversal syntax, and escaping symlinks.
public final class CapacitorFilesystem: @unchecked Sendable {
  public let dataRoot: URL
  private let fm = FileManager.default

  public static func defaultDataRoot() throws -> URL {
    let support = try FileManager.default.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    return support.appendingPathComponent("WA2Port", isDirectory: true)
  }

  public init(dataRoot: URL? = nil) throws {
    let root = try dataRoot ?? CapacitorFilesystem.defaultDataRoot()
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var mutable = root
    var values = URLResourceValues()
    values.isExcludedFromBackup = false
    try? mutable.setResourceValues(values)
    let canonical = CapacitorFilesystem.canonicalPath(of: root) ?? root.standardizedFileURL.path
    self.dataRoot = URL(fileURLWithPath: canonical, isDirectory: true).standardizedFileURL
    CapacitorPath.registerDataRoot(self.dataRoot)
  }

  public func directoryURL(_ directory: String) throws -> URL {
    switch directory.uppercased() {
    case "DATA", "DOCUMENTS", "LIBRARY_NO_CLOUD", "LIBRARY":
      return dataRoot
    case "CACHE":
      return try fm.url(
        for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    case "TEMPORARY":
      return fm.temporaryDirectory
    default:
      throw CapacitorPluginError("Invalid directory: \(directory)", code: "OS-PLUG-FILE-0010")
    }
  }

  public func resolve(path: String?, directory: String?) throws -> URL {
    let path = path ?? ""
    try CapacitorFilesystem.validatePathSyntax(path, original: path)
    if let directory, !directory.isEmpty {
      let base = try directoryURL(directory)
      let absolute =
        path.hasPrefix("/")
        && (path.hasPrefix(base.path) || CapacitorFilesystem.isSandboxPath(path))
      if path.lowercased().hasPrefix("file:") || absolute {
        return try resolve(path: path, directory: nil)
      }
      var relative = path
      while relative.hasPrefix("/") { relative.removeFirst() }
      let candidate = (relative.isEmpty ? base : base.appendingPathComponent(relative))
        .standardizedFileURL
      try validateContainment(candidate, allowedRoots: [base], original: path)
      return candidate
    }
    guard let local = CapacitorPath.localPath(path, dataRoot: dataRoot) else {
      throw CapacitorPluginError("Invalid path: \(path)", code: "OS-PLUG-FILE-0005")
    }
    try CapacitorFilesystem.validatePathSyntax(local, original: path)
    let candidate = URL(fileURLWithPath: local).standardizedFileURL
    try validateContainment(candidate, allowedRoots: [dataRoot], original: path)
    return candidate
  }

  public static func hasUnsafePathSyntax(_ raw: String) -> Bool {
    if containsUnsafeSyntax(raw) { return true }
    if raw.contains("%"), let decoded = raw.removingPercentEncoding, decoded != raw,
      containsUnsafeSyntax(decoded)
    {
      return true
    }
    return false
  }

  public static func validatePathSyntax(_ raw: String, original: String) throws {
    if hasUnsafePathSyntax(raw) {
      throw CapacitorPluginError(
        "Path traversal is not allowed: \(original)", code: "OS-PLUG-FILE-0005")
    }
  }

  private static func containsUnsafeSyntax(_ value: String) -> Bool {
    if value.contains("\0") || value.contains("\\") || value.contains("\r") || value.contains("\n")
    {
      return true
    }
    var inspect = value
    let lower = inspect.lowercased()
    if lower.hasPrefix("file://") {
      inspect = String(inspect.dropFirst("file://".count))
    } else if lower.hasPrefix("file:") {
      inspect = String(inspect.dropFirst("file:".count))
    }
    return inspect.split(separator: "/").contains("..")
  }

  public static func isInsideVibeOTA(_ canonicalPath: String, dataRoot: URL? = nil) -> Bool {
    let parts = canonicalPath.split(separator: "/").map { $0.lowercased() }
    if parts.contains("vibeota") || parts.contains("vibe_ota") {
      return true
    }
    if let dataRoot {
      let sibling = dataRoot.standardizedFileURL
        .deletingLastPathComponent()
        .appendingPathComponent("VibeOTA", isDirectory: true)
      if let canon = Self.canonicalPath(of: sibling),
        isEqualOrDescendant(canonicalPath, of: canon, caseInsensitive: true)
      {
        return true
      }
      let nested = dataRoot.standardizedFileURL.appendingPathComponent("vibe_ota", isDirectory: true)
      if let canon = Self.canonicalPath(of: nested),
        isEqualOrDescendant(canonicalPath, of: canon, caseInsensitive: true)
      {
        return true
      }
    }
    return false
  }

  public static func isInsideLibraryPreferences(_ canonicalPath: String) -> Bool {
    let parts = canonicalPath.split(separator: "/").map { $0.lowercased() }
    if parts.count >= 2 {
      for i in 0..<(parts.count - 1) where parts[i] == "library" && parts[i + 1] == "preferences" {
        return true
      }
    }
    return false
  }

  /// Validates and canonicalizes a served file path against `allowedRoots`, using symlink
  /// resolution and strict trailing-slash prefix containment while denying `VibeOTA`, `vibe_ota`,
  /// and `Library/Preferences`.
  public static func isAllowedServedPath(
    _ path: String, dataRoot: URL?, allowedRoots: [URL]
  ) -> String? {
    guard !path.isEmpty, path.hasPrefix("/"), !hasUnsafePathSyntax(path) else {
      return nil
    }
    guard !allowedRoots.isEmpty else { return nil }
    let resolvedURL = URL(fileURLWithPath: path).resolvingSymlinksInPath()
    guard let canonicalTarget = canonicalPath(of: resolvedURL) else {
      return nil
    }
    if isInsideVibeOTA(canonicalTarget, dataRoot: dataRoot)
      || isInsideLibraryPreferences(canonicalTarget)
    {
      return nil
    }
    let permitted = allowedRoots.contains { root in
      guard let canonicalRoot = canonicalPath(of: root.resolvingSymlinksInPath()) else {
        return false
      }
      return isContained(canonicalTarget, within: canonicalRoot, strict: true)
    }
    return permitted ? canonicalTarget : nil
  }

  private func validateContainment(_ candidate: URL, allowedRoots: [URL], original: String) throws {
    guard let canonicalTarget = CapacitorFilesystem.canonicalPath(of: candidate) else {
      throw CapacitorPluginError(
        "Path traversal is not allowed: \(original)", code: "OS-PLUG-FILE-0005")
    }
    if CapacitorFilesystem.isInsideVibeOTA(canonicalTarget, dataRoot: dataRoot)
      || CapacitorFilesystem.isInsideLibraryPreferences(canonicalTarget)
    {
      throw CapacitorPluginError(
        "Access to protected directory is not allowed: \(original)", code: "OS-PLUG-FILE-0005")
    }
    let permitted = allowedRoots.contains { root in
      guard let canonicalRoot = CapacitorFilesystem.canonicalPath(of: root) else { return false }
      return CapacitorFilesystem.isContained(canonicalTarget, within: canonicalRoot, strict: false)
    }
    guard permitted else {
      throw CapacitorPluginError(
        "Path is outside allowed directories: \(original)", code: "OS-PLUG-FILE-0005")
    }
  }

  private struct InodeKey: Equatable {
    let dev: dev_t
    let ino: ino_t
  }

  private static func statInode(_ path: String, followSymlinks: Bool) -> (
    key: InodeKey, isDirectory: Bool, isSymlink: Bool
  )? {
    var st = Darwin.stat()
    let rc: Int32
    if followSymlinks {
      let fd = path.withCString { Darwin.open($0, O_EVTONLY) }
      guard fd >= 0 else { return nil }
      defer { _ = Darwin.close(fd) }
      rc = Darwin.fstat(fd, &st)
    } else {
      rc = path.withCString { Darwin.lstat($0, &st) }
    }
    guard rc == 0 else { return nil }
    let ftype = st.st_mode & S_IFMT
    return (
      InodeKey(dev: st.st_dev, ino: st.st_ino),
      ftype == S_IFDIR,
      ftype == S_IFLNK
    )
  }

  /// Verifies that an already-canonicalized path `canonicalTarget` is contained within
  /// `canonicalRoot` (strictly beneath when `strict == true`, or equal/beneath when `false`).
  ///
  /// Uses exact string prefix checking first, then falls back to kernel `(st_dev, st_ino)`
  /// directory-ancestry verification. This safely handles case-insensitive APFS casing drift
  /// (`WA2Port` vs `wa2port`), Unicode NFC/NFD differences, and `/var` vs `/private/var` prefixes
  /// while remaining strict on case-sensitive volumes, sibling prefixes (`WA2Port_evil`), and
  /// escaping symlinks.
  public static func isContained(
    _ canonicalTarget: String, within canonicalRoot: String, strict: Bool
  ) -> Bool {
    if strict {
      if isStrictDescendantWithTrailingSlash(
        canonicalTarget, of: canonicalRoot, caseInsensitive: false)
      {
        return true
      }
    } else {
      if isEqualOrDescendant(canonicalTarget, of: canonicalRoot, caseInsensitive: false) {
        return true
      }
    }

    guard let rootInfo = statInode(canonicalRoot, followSymlinks: true), rootInfo.isDirectory else {
      return false
    }

    var current = URL(fileURLWithPath: canonicalTarget).standardizedFileURL
    var trailingCount = 0
    while true {
      if let startInfo = statInode(current.path, followSymlinks: false) {
        if startInfo.isSymlink { return false }
        var cursor = current
        var stepsUp = 0
        var visited = Set<String>()
        while true {
          let cursorPath = cursor.path
          if !visited.insert(cursorPath).inserted { break }
          guard let cursorInfo = statInode(cursorPath, followSymlinks: false) else { break }
          if cursorInfo.isSymlink { return false }
          if cursorInfo.key == rootInfo.key {
            return strict ? (trailingCount > 0 || stepsUp > 0) : true
          }
          let parent = cursor.deletingLastPathComponent().standardizedFileURL
          if parent.path == cursorPath { break }
          cursor = parent
          stepsUp += 1
        }
        return false
      }
      let name = current.lastPathComponent
      if name.isEmpty || name == "." || name == ".." { return false }
      let parent = current.deletingLastPathComponent().standardizedFileURL
      if parent.path == current.path { return false }
      trailingCount += 1
      current = parent
    }
  }

  public static func isEqualOrDescendant(
    _ path: String, of root: String, caseInsensitive: Bool
  ) -> Bool {
    var p = caseInsensitive ? path.lowercased() : path
    var r = caseInsensitive ? root.lowercased() : root
    while p.count > 1, p.hasSuffix("/") { p.removeLast() }
    while r.count > 1, r.hasSuffix("/") { r.removeLast() }
    if p == r { return true }
    if r == "/" { return p.hasPrefix("/") }
    return p.hasPrefix(r + "/")
  }

  /// Strict trailing-slash prefix check (prevents `/wa2_evil` matching `/wa2` and never matches root itself).
  public static func isStrictDescendantWithTrailingSlash(
    _ path: String, of root: String, caseInsensitive: Bool = false
  ) -> Bool {
    var p = caseInsensitive ? path.lowercased() : path
    var r = caseInsensitive ? root.lowercased() : root
    while p.count > 1, p.hasSuffix("/") { p.removeLast() }
    while r.count > 1, r.hasSuffix("/") { r.removeLast() }
    if r == "/" { return p.hasPrefix("/") && p.count > 1 }
    return p.hasPrefix(r + "/")
  }

  public static func canonicalPath(of url: URL) -> String? {
    let fm = FileManager.default
    let maxSymlinkHops = 40
    var current = url.standardizedFileURL
    var trailing: [String] = []
    var hops = 0

    while true {
      if let resolved = realPathString(current.path) {
        var result = URL(fileURLWithPath: resolved)
        for component in trailing.reversed() {
          result.appendPathComponent(component)
        }
        return result.standardizedFileURL.path
      }
      if let linkDest = try? fm.destinationOfSymbolicLink(atPath: current.path) {
        hops += 1
        if hops > maxSymlinkHops { return nil }
        let parentPath =
          realPathString(current.deletingLastPathComponent().path)
          ?? current.deletingLastPathComponent().path
        let parentDir = URL(fileURLWithPath: parentPath, isDirectory: true)
        var target =
          linkDest.hasPrefix("/")
          ? URL(fileURLWithPath: linkDest)
          : URL(fileURLWithPath: linkDest, relativeTo: parentDir)
        for component in trailing.reversed() {
          target.appendPathComponent(component)
        }
        current = target.standardizedFileURL
        trailing.removeAll()
        continue
      }
      let parent = current.deletingLastPathComponent().standardizedFileURL
      if parent.path == current.path {
        var result = current
        for component in trailing.reversed() {
          result.appendPathComponent(component)
        }
        return result.standardizedFileURL.path
      }
      trailing.append(current.lastPathComponent)
      current = parent
    }
  }

  private static func realPathString(_ path: String) -> String? {
    guard let resolved = path.withCString({ realpath($0, nil) }) else {
      return nil
    }
    defer { free(resolved) }
    let raw = String(cString: resolved)
    if let canonical = try? URL(fileURLWithPath: raw)
      .resourceValues(forKeys: [.canonicalPathKey]).canonicalPath,
      !canonical.isEmpty
    {
      return canonical
    }
    return raw
  }

  static func isSandboxPath(_ path: String) -> Bool {
    let lower = path.lowercased()
    let name = CapacitorPath.dataRootName.lowercased()
    return path.contains(CapacitorPath.containerMarker) || lower.contains("/\(name)/")
      || lower.hasSuffix("/\(name)")
  }

  private func url(
    _ options: [String: Any], pathKey: String = "path", directoryKey: String = "directory"
  ) throws -> URL {
    try resolve(path: options[pathKey] as? String, directory: options[directoryKey] as? String)
  }

  // MARK: - Plugin methods

  public func getUri(_ options: [String: Any]) throws -> [String: Any] {
    ["uri": CapacitorPath.fileURI(try url(options))]
  }

  public func stat(_ options: [String: Any]) throws -> [String: Any] {
    let target = try url(options)
    guard fm.fileExists(atPath: target.path) else {
      throw CapacitorPluginError("File does not exist", code: "OS-PLUG-FILE-0008")
    }
    return try fileInfo(target)
  }

  public func readFile(_ options: [String: Any]) throws -> [String: Any] {
    let target = try url(options)
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: target.path, isDirectory: &isDir), !isDir.boolValue else {
      throw CapacitorPluginError("File does not exist", code: "OS-PLUG-FILE-0008")
    }
    let data = try Data(contentsOf: target, options: .mappedIfSafe)
    if let encoding = options["encoding"] as? String,
      let enc = CapacitorFilesystem.stringEncoding(encoding)
    {
      guard let text = String(data: data, encoding: enc) ?? String(data: data, encoding: .isoLatin1)
      else {
        throw CapacitorPluginError("Unable to decode file with encoding \(encoding)")
      }
      return ["data": text]
    }
    return ["data": data.base64EncodedString()]
  }

  public func writeFile(_ options: [String: Any]) throws -> [String: Any] {
    let target = try url(options)
    let data = try payload(options)
    try ensureParent(of: target, recursive: (options["recursive"] as? Bool) ?? false)
    try data.write(to: target, options: .atomic)
    return ["uri": CapacitorPath.fileURI(target)]
  }

  public func appendFile(_ options: [String: Any]) throws {
    let target = try url(options)
    let data = try payload(options)
    if !fm.fileExists(atPath: target.path) {
      try ensureParent(of: target, recursive: true)
      try data.write(to: target)
      return
    }
    let handle = try FileHandle(forWritingTo: target)
    defer { try? handle.close() }
    try handle.seekToEnd()
    try handle.write(contentsOf: data)
  }

  public func deleteFile(_ options: [String: Any]) throws {
    let target = try url(options)
    guard fm.fileExists(atPath: target.path) else {
      throw CapacitorPluginError("File does not exist", code: "OS-PLUG-FILE-0008")
    }
    try fm.removeItem(at: target)
  }

  public func mkdir(_ options: [String: Any]) throws {
    let target = try url(options)
    var isDir: ObjCBool = false
    if fm.fileExists(atPath: target.path, isDirectory: &isDir) {
      if isDir.boolValue { return }
      throw CapacitorPluginError("A file already exists at this path", code: "OS-PLUG-FILE-0010")
    }
    try fm.createDirectory(
      at: target, withIntermediateDirectories: (options["recursive"] as? Bool) ?? false)
  }

  public func rmdir(_ options: [String: Any]) throws {
    let target = try url(options)
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: target.path, isDirectory: &isDir) else {
      throw CapacitorPluginError("Folder does not exist", code: "OS-PLUG-FILE-0008")
    }
    let recursive = (options["recursive"] as? Bool) ?? false
    if isDir.boolValue, !recursive, !(try fm.contentsOfDirectory(atPath: target.path)).isEmpty {
      throw CapacitorPluginError("Folder is not empty", code: "OS-PLUG-FILE-0011")
    }
    try fm.removeItem(at: target)
  }

  public func readdir(_ options: [String: Any]) throws -> [String: Any] {
    let target = try url(options)
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: target.path, isDirectory: &isDir), isDir.boolValue else {
      throw CapacitorPluginError("Folder does not exist", code: "OS-PLUG-FILE-0008")
    }
    let names = try fm.contentsOfDirectory(atPath: target.path).sorted()
    let files: [[String: Any]] = names.compactMap { name in
      let lower = name.lowercased()
      if lower == "vibeota" || lower == "vibe_ota" { return nil }
      let child = target.appendingPathComponent(name)
      guard let canon = CapacitorFilesystem.canonicalPath(of: child),
        !CapacitorFilesystem.isInsideVibeOTA(canon, dataRoot: dataRoot)
      else { return nil }
      return try? fileInfo(child)
    }
    return ["files": files]
  }

  public func rename(_ options: [String: Any]) throws {
    let (from, to) = try fromTo(options)
    if from == to { return }
    try ensureParent(of: to, recursive: true)
    var fromIsDir: ObjCBool = false
    var toIsDir: ObjCBool = false
    let fromExists = fm.fileExists(atPath: from.path, isDirectory: &fromIsDir)
    let toExists = fm.fileExists(atPath: to.path, isDirectory: &toIsDir)
    if fromExists, toExists, !fromIsDir.boolValue, !toIsDir.boolValue {
      _ = try fm.replaceItemAt(to, withItemAt: from)
      return
    }
    if toExists { try fm.removeItem(at: to) }
    try fm.moveItem(at: from, to: to)
  }

  public func copy(_ options: [String: Any]) throws -> [String: Any] {
    let (from, to) = try fromTo(options)
    if from != to {
      if fm.fileExists(atPath: to.path) { try fm.removeItem(at: to) }
      try ensureParent(of: to, recursive: true)
      try fm.copyItem(at: from, to: to)
    }
    return ["uri": CapacitorPath.fileURI(to)]
  }

  public func permissions() -> [String: Any] { ["publicStorage": "granted"] }

  public static func stringEncoding(_ name: String) -> String.Encoding? {
    switch name.lowercased() {
    case "utf8", "utf-8": return .utf8
    case "utf16", "utf-16": return .utf16
    case "ascii": return .ascii
    default: return nil
    }
  }

  public func fileInfo(_ target: URL) throws -> [String: Any] {
    let attrs = try fm.attributesOfItem(atPath: target.path)
    let isDir = (attrs[.type] as? FileAttributeType) == .typeDirectory
    let mtime = (attrs[.modificationDate] as? Date) ?? Date(timeIntervalSince1970: 0)
    let ctime = (attrs[.creationDate] as? Date) ?? mtime
    let size = (attrs[.size] as? NSNumber)?.int64Value ?? 0
    return [
      "name": target.lastPathComponent,
      "type": isDir ? "directory" : "file",
      "size": isDir ? 0 : size,
      "ctime": Int64(ctime.timeIntervalSince1970 * 1000),
      "mtime": Int64(mtime.timeIntervalSince1970 * 1000),
      "uri": CapacitorPath.fileURI(target),
    ]
  }

  private func payload(_ options: [String: Any]) throws -> Data {
    guard let raw = options["data"] as? String else {
      throw CapacitorPluginError("Must provide data to write", code: "OS-PLUG-FILE-0012")
    }
    if let encoding = options["encoding"] as? String,
      let enc = CapacitorFilesystem.stringEncoding(encoding)
    {
      guard let data = raw.data(using: enc) else {
        throw CapacitorPluginError("Unable to encode data")
      }
      return data
    }
    return try CapacitorFilesystem.decodeBase64(raw)
  }

  public static func decodeBase64(_ raw: String) throws -> Data {
    var body = raw
    if body.hasPrefix("data:"), let comma = body.firstIndex(of: ",") {
      body = String(body[body.index(after: comma)...])
    }
    body = body.replacingOccurrences(of: "\n", with: "").replacingOccurrences(of: "\r", with: "")
    let padded =
      body.count % 4 == 0 ? body : body + String(repeating: "=", count: 4 - body.count % 4)
    guard let data = Data(base64Encoded: padded) else {
      throw CapacitorPluginError(
        "The supplied data is not valid base64 content", code: "OS-PLUG-FILE-0013")
    }
    return data
  }

  private func ensureParent(of target: URL, recursive: Bool) throws {
    let parent = target.deletingLastPathComponent()
    if fm.fileExists(atPath: parent.path) { return }
    guard recursive else {
      throw CapacitorPluginError("Parent folder doesn't exist", code: "OS-PLUG-FILE-0008")
    }
    try fm.createDirectory(at: parent, withIntermediateDirectories: true)
  }

  private func fromTo(_ options: [String: Any]) throws -> (URL, URL) {
    let from = try url(options, pathKey: "from", directoryKey: "directory")
    let toDirectory = (options["toDirectory"] as? String) ?? (options["directory"] as? String)
    let to = try resolve(path: options["to"] as? String, directory: toDirectory)
    guard fm.fileExists(atPath: from.path) else {
      throw CapacitorPluginError("File does not exist", code: "OS-PLUG-FILE-0008")
    }
    return (from, to)
  }
}
