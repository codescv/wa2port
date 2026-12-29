// Copyright 2026 Google LLC
//
// RFC 4918 WebDAV (and Cloudflare R2 WebDAV) client implementing `CloudDriveClient`
// using relative paths as `DriveRemoteFile.id` (`WA2Port Sync`, `WA2Port Sync/saves`,
// `WA2Port Sync/system.json`, `WA2Port Sync/saves/slot_01.json`).

import Foundation

/// Errors produced by `WebDavClient`.
public enum WebDavError: Error, LocalizedError, Equatable, Sendable {
  case invalidURL(String)
  case notConfigured
  case unauthorized(status: Int)
  case notFound(String)
  case http(status: Int, message: String)
  case badResponse(String)
  case network(String)

  public var errorDescription: String? {
    switch self {
    case .invalidURL:
      return L10n.tr(.syncWebDavErrInvalidUrl)
    case .notConfigured:
      return L10n.tr(.syncWebDavErrNotConfigured)
    case .unauthorized(let status):
      return L10n.tr(.syncWebDavErrUnauthorized, status)
    case .notFound(let path):
      return L10n.tr(.syncWebDavErrNotFound, path)
    case .http(let status, let message):
      return L10n.tr(.syncWebDavErrHttp, status, message)
    case .badResponse(let detail):
      return L10n.tr(.syncWebDavErrBadResponse, detail)
    case .network(let detail):
      return L10n.tr(.syncWebDavErrNetwork, detail)
    }
  }
}

/// Whether 32-hex ETags from a given WebDAV server have been verified to equal content MD5. Servers
/// like Cloudflare R2 / S3 emit content MD5 ETags (`trusted`), whereas servers like Nextcloud /
/// ownCloud emit 32-hex metadata ETags (`untrusted`). Until verified via an actual `GET` or `PUT`,
/// `listChildren` returns `md5Checksum = nil` so the sync engine falls back to download-and-hash
/// without risking re-upload or conflict loops.
public enum WebDavETagMd5Trust: String, Codable, Equatable, Sendable {
  case unknown
  case trusted
  case untrusted
}

/// Raw parsed entry from a WebDAV `207 Multi-Status` XML response.
public struct WebDavPropEntry: Equatable, Sendable {
  public var href: String
  public var isCollection: Bool
  public var contentLength: Int64
  public var etag: String?
  public var lastModified: String?
  public var contentType: String?

  public init(
    href: String,
    isCollection: Bool = false,
    contentLength: Int64 = 0,
    etag: String? = nil,
    lastModified: String? = nil,
    contentType: String? = nil
  ) {
    self.href = href
    self.isCollection = isCollection
    self.contentLength = contentLength
    self.etag = etag
    self.lastModified = lastModified
    self.contentType = contentType
  }
}

/// Namespace-agnostic, XXE-safe RFC 4918 `207 Multi-Status` XML parser built on Foundation's
/// `XMLParser`. Matches local element names (`response`, `href`, `propstat`, `status`, `prop`,
/// `resourcetype`, `collection`, `getcontentlength`, `getetag`, `getlastmodified`,
/// `getcontenttype`) regardless of `D:`, `d:`, default, or custom namespace prefixes.
public final class WebDavMultiStatusParser: NSObject, XMLParserDelegate {
  private var entries: [WebDavPropEntry] = []
  private var parseError: Error?

  private var inResponse = false
  private var inPropstat = false
  private var inProp = false
  private var inResourceType = false

  private var currentHref = ""
  private var currentPropstatStatus = ""
  private var propstatIsCollection = false
  private var propstatContentLength: Int64?
  private var propstatETag: String?
  private var propstatLastModified: String?
  private var propstatContentType: String?

  private var mergedIsCollection = false
  private var mergedContentLength: Int64 = 0
  private var mergedETag: String?
  private var mergedLastModified: String?
  private var mergedContentType: String?

  private var activeTextElement: String?
  private var textBuffer = ""

  public static func parse(_ data: Data) throws -> [WebDavPropEntry] {
    let parser = XMLParser(data: data)
    parser.shouldResolveExternalEntities = false
    parser.shouldProcessNamespaces = true
    parser.shouldReportNamespacePrefixes = false
    let delegate = WebDavMultiStatusParser()
    parser.delegate = delegate
    guard parser.parse() else {
      let msg =
        delegate.parseError?.localizedDescription ?? parser.parserError?.localizedDescription
        ?? "Malformed Multi-Status XML"
      throw WebDavError.badResponse(msg)
    }
    return delegate.entries
  }

  private static func localName(_ elementName: String) -> String {
    if let colon = elementName.lastIndex(of: ":") {
      return String(elementName[elementName.index(after: colon)...]).lowercased()
    }
    return elementName.lowercased()
  }

  private static func isSuccessStatus(_ statusLine: String) -> Bool {
    let trimmed = statusLine.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return true }
    let parts = trimmed.split(whereSeparator: { $0.isWhitespace })
    if parts.count >= 2, let code = Int(parts[1]) {
      return (200..<300).contains(code)
    }
    return trimmed.contains(" 200") || trimmed.contains(" 20")
  }

  public func parser(
    _ parser: XMLParser,
    didStartElement elementName: String,
    namespaceURI: String?,
    qualifiedName qName: String?,
    attributes attributeDict: [String: String] = [:]
  ) {
    let name = Self.localName(elementName)
    switch name {
    case "response":
      inResponse = true
      inPropstat = false
      inProp = false
      inResourceType = false
      currentHref = ""
      mergedIsCollection = false
      mergedContentLength = 0
      mergedETag = nil
      mergedLastModified = nil
      mergedContentType = nil
      activeTextElement = nil
      textBuffer = ""

    case "href":
      if inResponse && !inPropstat {
        activeTextElement = "href"
        textBuffer = ""
      }

    case "propstat":
      if inResponse {
        inPropstat = true
        inProp = false
        inResourceType = false
        currentPropstatStatus = ""
        propstatIsCollection = false
        propstatContentLength = nil
        propstatETag = nil
        propstatLastModified = nil
        propstatContentType = nil
      }

    case "status":
      if inPropstat && !inProp {
        activeTextElement = "status"
        textBuffer = ""
      }

    case "prop":
      if inPropstat {
        inProp = true
      }

    case "resourcetype":
      if inProp {
        inResourceType = true
      }

    case "collection":
      if inResourceType {
        propstatIsCollection = true
      }

    case "getcontentlength", "getetag", "getlastmodified", "getcontenttype":
      if inProp {
        activeTextElement = name
        textBuffer = ""
      }

    default:
      break
    }
  }

  public func parser(_ parser: XMLParser, foundCharacters string: String) {
    if activeTextElement != nil {
      textBuffer.append(string)
    }
  }

  public func parser(
    _ parser: XMLParser,
    didEndElement elementName: String,
    namespaceURI: String?,
    qualifiedName qName: String?
  ) {
    let name = Self.localName(elementName)
    let text = textBuffer.trimmingCharacters(in: .whitespacesAndNewlines)

    switch name {
    case "href":
      if activeTextElement == "href" {
        if currentHref.isEmpty {
          currentHref = text
        }
        activeTextElement = nil
        textBuffer = ""
      }

    case "status":
      if activeTextElement == "status" {
        currentPropstatStatus = text
        activeTextElement = nil
        textBuffer = ""
      }

    case "getcontentlength":
      if activeTextElement == "getcontentlength" {
        if let len = Int64(text) {
          propstatContentLength = len
        }
        activeTextElement = nil
        textBuffer = ""
      }

    case "getetag":
      if activeTextElement == "getetag" {
        if !text.isEmpty {
          propstatETag = text
        }
        activeTextElement = nil
        textBuffer = ""
      }

    case "getlastmodified":
      if activeTextElement == "getlastmodified" {
        if !text.isEmpty {
          propstatLastModified = text
        }
        activeTextElement = nil
        textBuffer = ""
      }

    case "getcontenttype":
      if activeTextElement == "getcontenttype" {
        if !text.isEmpty {
          propstatContentType = text
        }
        activeTextElement = nil
        textBuffer = ""
      }

    case "resourcetype":
      inResourceType = false

    case "prop":
      inProp = false

    case "propstat":
      if inPropstat {
        if Self.isSuccessStatus(currentPropstatStatus) {
          if propstatIsCollection { mergedIsCollection = true }
          if let len = propstatContentLength { mergedContentLength = len }
          if let etag = propstatETag { mergedETag = etag }
          if let mod = propstatLastModified { mergedLastModified = mod }
          if let ct = propstatContentType { mergedContentType = ct }
        }
        inPropstat = false
        inProp = false
        inResourceType = false
      }

    case "response":
      if inResponse {
        if !currentHref.isEmpty {
          entries.append(
            WebDavPropEntry(
              href: currentHref,
              isCollection: mergedIsCollection,
              contentLength: mergedContentLength,
              etag: mergedETag,
              lastModified: mergedLastModified,
              contentType: mergedContentType))
        }
        inResponse = false
      }

    default:
      break
    }
  }

  public func parser(_ parser: XMLParser, parseErrorOccurred parseError: Error) {
    self.parseError = parseError
  }
}

/// `URLSessionTaskDelegate` that refuses automatic HTTP redirects so `Authorization: Basic` headers
/// are never silently forwarded to another origin.
private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

/// RFC 4918 WebDAV / Cloudflare R2 client implementing `CloudDriveClient`.
public final class WebDavClient: CloudDriveClient, @unchecked Sendable {
  public static let userAgent = "WA2Port-WebDAV/1.0"
  public static let defaultRetryDelaysNs: [UInt64] = [250_000_000, 750_000_000]

  /// Strict ASCII-only RFC 3986 unreserved characters (`ALPHA / DIGIT / "-" / "." / "_" / "~"`).
  /// Unlike `CharacterSet.alphanumerics`, this excludes non-ASCII Unicode letters so CJK and
  /// accented characters are always UTF-8 percent-encoded in URLs.
  private static let rfc3986Unreserved = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

  private static let noRedirectDelegate = NoRedirectSessionDelegate()

  private static let propfindTestBody = Data(
    """
    <?xml version="1.0" encoding="utf-8"?>
    <d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>
    """.utf8)

  private static let propfindListBody = Data(
    """
    <?xml version="1.0" encoding="utf-8"?>
    <d:propfind xmlns:d="DAV:">
      <d:prop>
        <d:resourcetype/>
        <d:getcontentlength/>
        <d:getetag/>
        <d:getlastmodified/>
        <d:getcontenttype/>
      </d:prop>
    </d:propfind>
    """.utf8)

  public let baseUrl: String
  public let username: String
  private let password: String
  private let authorizationHeader: String?
  public let transport: DriveHTTPTransport
  private let now: @Sendable () -> Date
  private let retryDelaysNs: [UInt64]
  private let trustLock = NSLock()
  private var _etagMd5Trust: WebDavETagMd5Trust
  private let onETagTrustChanged: (@Sendable (WebDavETagMd5Trust) -> Void)?

  public var etagMd5Trust: WebDavETagMd5Trust {
    trustLock.withLock { _etagMd5Trust }
  }

  /// Creates an ephemeral, no-cache, no-cookie, no-redirect `URLSession` suitable for WebDAV
  /// requests.
  public static func makeEphemeralSession() -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.httpCookieAcceptPolicy = .never
    config.httpCookieStorage = nil
    config.urlCache = nil
    config.urlCredentialStorage = nil
    config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    config.timeoutIntervalForRequest = 30
    config.timeoutIntervalForResource = 60
    return URLSession(
      configuration: config, delegate: noRedirectDelegate, delegateQueue: nil)
  }

  /// Normalizes a user-entered WebDAV server URL by trimming whitespace and stripping trailing
  /// slashes. Returns `nil` if the URL is not a valid `http://` or `https://` URL with a host.
  public static func normalizeBaseUrl(_ raw: String) -> String? {
    var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    while trimmed.hasSuffix("/") {
      trimmed.removeLast()
    }
    guard !trimmed.isEmpty,
      let comps = URLComponents(string: trimmed),
      let scheme = comps.scheme?.lowercased(),
      scheme == "http" || scheme == "https",
      let host = comps.host,
      !host.isEmpty
    else {
      return nil
    }
    return trimmed
  }

  /// Stable, secret-free baseline scope identifier for `(baseUrl, username)` so switching accounts
  /// on a shared-endpoint WebDAV host (e.g. Nutstore) resets the sync baseline.
  public static func baselineScopeKey(baseUrl: String, username: String) -> String {
    let normUrl =
      normalizeBaseUrl(baseUrl) ?? baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    let normUser = username.trimmingCharacters(in: .whitespacesAndNewlines)
    return "\(normUrl)|\(normUser)"
  }

  /// Percent-encodes a single WebDAV path segment using strict ASCII RFC 3986 unreserved chars.
  public static func encodePathSegment(_ segment: String) -> String {
    segment.addingPercentEncoding(withAllowedCharacters: rfc3986Unreserved) ?? segment
  }

  /// Encodes each path segment individually (`WA2Port Sync/saves` -> `WA2Port%20Sync/saves`).
  public static func encodeRelativePath(_ relPath: String) -> String {
    relPath
      .split(separator: "/", omittingEmptySubsequences: true)
      .map { encodePathSegment(String($0)) }
      .joined(separator: "/")
  }

  /// Extracts a lowercase 32-hex token from an ETag (`"abc..."` or `W/"ABC..."`), or `nil` for
  /// non-MD5 / multipart ETags (e.g. `"abc...-2"` or `"inode-size-mtime"`).
  public static func parseMd5FromETag(_ rawETag: String?) -> String? {
    guard var tag = rawETag?.trimmingCharacters(in: .whitespacesAndNewlines), !tag.isEmpty else {
      return nil
    }
    if tag.hasPrefix("W/") || tag.hasPrefix("w/") {
      tag = String(tag.dropFirst(2)).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    tag = tag.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
    guard tag.count == 32,
      tag.unicodeScalars.allSatisfy({
        (0x30...0x39).contains($0.value)
          || (0x41...0x46).contains($0.value)
          || (0x61...0x66).contains($0.value)
      })
    else {
      return nil
    }
    return tag.lowercased()
  }

  /// Parses an HTTP `Last-Modified` / WebDAV `getlastmodified` date (RFC 1123, RFC 850, asctime, or
  /// ISO-8601 / RFC 3339) into epoch milliseconds.
  public static func parseModifiedTimeMs(_ raw: String?) -> Int64? {
    guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return nil
    }
    if let iso = GoogleDriveAPI.parseRFC3339(raw) {
      return Int64((iso.timeIntervalSince1970 * 1000.0).rounded())
    }
    let formats = [
      "EEE, dd MMM yyyy HH:mm:ss zzz",
      "EEE, dd MMM yyyy HH:mm:ss Z",
      "EEEE, dd-MMM-yy HH:mm:ss zzz",
      "EEE MMM d HH:mm:ss yyyy",
    ]
    let locale = Locale(identifier: "en_US_POSIX")
    let gmt = TimeZone(secondsFromGMT: 0)
    for fmt in formats {
      let df = DateFormatter()
      df.locale = locale
      df.timeZone = gmt
      df.dateFormat = fmt
      if let date = df.date(from: raw) {
        return Int64((date.timeIntervalSince1970 * 1000.0).rounded())
      }
    }
    return nil
  }

  /// Normalizes a WebDAV `<href>` (absolute URL or path-only) into a decoded path without a
  /// trailing slash (preserving `"/"` for root).
  public static func normalizeDecodedPath(_ hrefOrURL: String) -> String {
    let trimmed = hrefOrURL.trimmingCharacters(in: .whitespacesAndNewlines)
    let rawPath: String
    if trimmed.contains("://"), let comps = URLComponents(string: trimmed) {
      rawPath = comps.percentEncodedPath
    } else {
      let withoutFragment =
        trimmed.split(separator: "#", maxSplits: 1).first.map(String.init)
        ?? trimmed
      rawPath =
        withoutFragment.split(separator: "?", maxSplits: 1).first.map(String.init)
        ?? withoutFragment
    }
    let decoded = rawPath.removingPercentEncoding ?? rawPath
    var normalized = decoded
    while normalized.count > 1 && normalized.hasSuffix("/") {
      normalized.removeLast()
    }
    if normalized.isEmpty {
      return "/"
    }
    return normalized
  }

  public init(
    baseUrl: String,
    username: String,
    password: String,
    transport: DriveHTTPTransport? = nil,
    initialETagTrust: WebDavETagMd5Trust = .unknown,
    onETagTrustChanged: (@Sendable (WebDavETagMd5Trust) -> Void)? = nil,
    retryDelaysNs: [UInt64] = WebDavClient.defaultRetryDelaysNs,
    now: @escaping @Sendable () -> Date = { Date() }
  ) throws {
    guard let normalized = Self.normalizeBaseUrl(baseUrl) else {
      throw WebDavError.invalidURL(baseUrl)
    }
    self.baseUrl = normalized
    self.username = username
    self.password = password
    if !username.isEmpty || !password.isEmpty {
      let token = Data("\(username):\(password)".utf8).base64EncodedString()
      self.authorizationHeader = "Basic \(token)"
    } else {
      self.authorizationHeader = nil
    }
    self.transport = transport ?? URLSessionDriveTransport(session: Self.makeEphemeralSession())
    self._etagMd5Trust = initialETagTrust
    self.onETagTrustChanged = onETagTrustChanged
    self.retryDelaysNs = retryDelaysNs
    self.now = now
  }

  // MARK: - ETag MD5 Verification

  private func observeETag(_ rawETag: String?, contentMd5: String) {
    guard let etagHex = Self.parseMd5FromETag(rawETag) else { return }
    let matches = (etagHex == contentMd5.lowercased())
    let updated: WebDavETagMd5Trust? = trustLock.withLock {
      if !matches {
        if _etagMd5Trust != .untrusted {
          _etagMd5Trust = .untrusted
          return .untrusted
        }
        return nil
      }
      if _etagMd5Trust == .unknown {
        _etagMd5Trust = .trusted
        return .trusted
      }
      return nil
    }
    if let updated {
      onETagTrustChanged?(updated)
    }
  }

  // MARK: - Secret Redaction

  /// Strips credentials and Basic auth headers from error strings so secrets are never leaked.
  public func redactSecrets(in text: String) -> String {
    var out = text
    if let auth = authorizationHeader {
      out = out.replacingOccurrences(of: auth, with: "Basic [REDACTED]")
      if auth.hasPrefix("Basic ") {
        let b64 = String(auth.dropFirst("Basic ".count))
        if !b64.isEmpty {
          out = out.replacingOccurrences(of: b64, with: "[REDACTED]")
        }
      }
    }
    if !password.isEmpty {
      out = out.replacingOccurrences(of: password, with: "[REDACTED]")
    }
    if let regex = try? NSRegularExpression(pattern: #"Basic\s+[A-Za-z0-9+/=]+"#, options: []) {
      let range = NSRange(out.startIndex..<out.endIndex, in: out)
      out = regex.stringByReplacingMatches(
        in: out, options: [], range: range, withTemplate: "Basic [REDACTED]")
    }
    if let userInfoRegex = try? NSRegularExpression(
      pattern: #"(https?://)([^/@\s]+@)"#, options: [.caseInsensitive])
    {
      let range = NSRange(out.startIndex..<out.endIndex, in: out)
      out = userInfoRegex.stringByReplacingMatches(
        in: out, options: [], range: range, withTemplate: "$1[REDACTED]@")
    }
    return out
  }

  // MARK: - URL & Request Construction

  private func cleanParent(_ parentId: String?) -> String? {
    guard let raw = parentId?.trimmingCharacters(in: CharacterSet(charactersIn: "/")),
      !raw.isEmpty,
      raw != "root"
    else { return nil }
    return raw
  }

  private var hasSubpathBase: Bool {
    guard let comps = URLComponents(string: baseUrl) else { return false }
    let trimmedPath = comps.percentEncodedPath.trimmingCharacters(
      in: CharacterSet(charactersIn: "/"))
    return !trimmedPath.isEmpty
  }

  public func url(forRelativePath relPath: String, isDirectory: Bool) throws -> URL {
    let encoded = Self.encodeRelativePath(relPath)
    let raw: String
    if encoded.isEmpty {
      raw = "\(baseUrl)/"
    } else if isDirectory {
      raw = "\(baseUrl)/\(encoded)/"
    } else {
      raw = "\(baseUrl)/\(encoded)"
    }
    guard let url = URL(string: raw) else {
      throw WebDavError.invalidURL(redactSecrets(in: raw))
    }
    return url
  }

  private func makeRequest(
    url: URL,
    method: String,
    headers: [String: String] = [:],
    body: Data? = nil
  ) -> URLRequest {
    var req = URLRequest(url: url)
    req.httpMethod = method
    req.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
    if let auth = authorizationHeader {
      req.setValue(auth, forHTTPHeaderField: "Authorization")
    }
    for (k, v) in headers {
      req.setValue(v, forHTTPHeaderField: k)
    }
    req.httpBody = body
    return req
  }

  private static func isRetryableStatus(_ status: Int) -> Bool {
    status == 429 || status == 502 || status == 503 || status == 504
  }

  private func retryDelayNs(for response: HTTPURLResponse, attempt: Int) -> UInt64 {
    if let raw = response.value(forHTTPHeaderField: "Retry-After")?
      .trimmingCharacters(in: .whitespacesAndNewlines),
      let seconds = Double(raw), seconds >= 0
    {
      let capped = min(seconds, 5.0)
      return UInt64((capped * 1_000_000_000.0).rounded())
    }
    return retryDelaysNs[min(attempt, retryDelaysNs.count - 1)]
  }

  private func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    var attempt = 0
    while true {
      try Task.checkCancellation()
      let result: (Data, HTTPURLResponse)
      do {
        result = try await transport.send(request)
      } catch is CancellationError {
        throw CancellationError()
      } catch let err as WebDavError {
        throw err
      } catch {
        throw WebDavError.network(redactSecrets(in: error.localizedDescription))
      }

      if Self.isRetryableStatus(result.1.statusCode) && attempt < retryDelaysNs.count {
        let delay = retryDelayNs(for: result.1, attempt: attempt)
        attempt += 1
        if delay > 0 {
          try await Task.sleep(nanoseconds: delay)
        }
        continue
      }
      return result
    }
  }

  private func httpError(status: Int, body: Data) -> WebDavError {
    if status == 401 || status == 403 {
      return .unauthorized(status: status)
    }
    let fallback = HTTPURLResponse.localizedString(forStatusCode: status)
    let bodySnippet = String(data: body.prefix(256), encoding: .utf8)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let rawMsg =
      (bodySnippet?.isEmpty == false && !(bodySnippet!.hasPrefix("<")))
      ? bodySnippet! : fallback
    return .http(status: status, message: redactSecrets(in: rawMsg))
  }

  private func nowMs() -> Int64 {
    Int64((now().timeIntervalSince1970 * 1000.0).rounded())
  }

  // MARK: - WebDAV Operations

  /// Verifies server reachability and credentials via `PROPFIND Depth: 0` against `baseUrl/`. If a
  /// fresh subpath base URL (e.g. `https://dav.example.com/wa2port`) returns `404`, attempts to
  /// create it via `MKCOL` (`200`/`201`/`204`/`405`) and re-verifies with `PROPFIND Depth: 0`.
  public func testConnection() async throws {
    let target = try url(forRelativePath: "", isDirectory: true)
    let propReq = makeRequest(
      url: target,
      method: "PROPFIND",
      headers: [
        "Depth": "0",
        "Content-Type": "application/xml; charset=utf-8",
      ],
      body: Self.propfindTestBody)
    let (data, resp) = try await send(propReq)
    if resp.statusCode == 401 || resp.statusCode == 403 {
      throw WebDavError.unauthorized(status: resp.statusCode)
    }
    if (200..<300).contains(resp.statusCode) {
      return
    }
    if resp.statusCode == 404 {
      let mkcolReq = makeRequest(url: target, method: "MKCOL")
      let (_, mkcolResp) = try await send(mkcolReq)
      let mkcolStatus = mkcolResp.statusCode
      if mkcolStatus == 401 || mkcolStatus == 403 {
        throw WebDavError.unauthorized(status: mkcolStatus)
      }
      if mkcolStatus == 200 || mkcolStatus == 201 || mkcolStatus == 204 || mkcolStatus == 405 {
        let (recheckData, recheckResp) = try await send(propReq)
        if recheckResp.statusCode == 401 || recheckResp.statusCode == 403 {
          throw WebDavError.unauthorized(status: recheckResp.statusCode)
        }
        if (200..<300).contains(recheckResp.statusCode) {
          return
        }
        throw httpError(status: recheckResp.statusCode, body: recheckData)
      }
      throw WebDavError.notFound(Self.normalizeDecodedPath(target.absoluteString))
    }
    throw httpError(status: resp.statusCode, body: data)
  }

  /// Creates folder `name` under `parentId` via `MKCOL` (treating `200`/`201`/`204`/`405` as
  /// success and recursively creating missing parents on `409`).
  public func findOrCreateFolder(name: String, parentId: String) async throws -> DriveRemoteFile {
    try await findOrCreateFolder(name: name, parentId: Optional(parentId))
  }

  /// Optional-parent overload of `findOrCreateFolder`.
  public func findOrCreateFolder(name: String, parentId: String? = nil) async throws
    -> DriveRemoteFile
  {
    let parent = cleanParent(parentId)
    let cleanName = name.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let relPath = parent.map { "\($0)/\(cleanName)" } ?? cleanName
    try await ensureCollection(relPath: relPath)
    return DriveRemoteFile(
      id: relPath,
      name: cleanName,
      mimeType: GoogleDriveAPI.folderMimeType,
      parents: parent.map { [$0] } ?? [])
  }

  private func ensureCollection(relPath: String) async throws {
    let trimmed = relPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !trimmed.isEmpty else { return }

    let target = try url(forRelativePath: trimmed, isDirectory: true)
    let req = makeRequest(url: target, method: "MKCOL")
    let (data, resp) = try await send(req)
    let status = resp.statusCode

    if status == 200 || status == 201 || status == 204 || status == 405 {
      return
    }
    if status == 409 {
      if let slash = trimmed.lastIndex(of: "/") {
        let parentPath = String(trimmed[..<slash])
        if !parentPath.isEmpty {
          try await ensureCollection(relPath: parentPath)
          let retryReq = makeRequest(url: target, method: "MKCOL")
          let (retryData, retryResp) = try await send(retryReq)
          let retryStatus = retryResp.statusCode
          if retryStatus == 200 || retryStatus == 201 || retryStatus == 204 || retryStatus == 405 {
            return
          }
          throw httpError(status: retryStatus, body: retryData)
        }
      } else if hasSubpathBase {
        // Fresh subpath base URL does not exist yet: try creating base collection once.
        let baseTarget = try url(forRelativePath: "", isDirectory: true)
        let (_, baseResp) = try await send(makeRequest(url: baseTarget, method: "MKCOL"))
        if baseResp.statusCode == 200 || baseResp.statusCode == 201 || baseResp.statusCode == 204
          || baseResp.statusCode == 405
        {
          let (retryData, retryResp) = try await send(makeRequest(url: target, method: "MKCOL"))
          if retryResp.statusCode == 200 || retryResp.statusCode == 201
            || retryResp.statusCode == 204 || retryResp.statusCode == 405
          {
            return
          }
          throw httpError(status: retryResp.statusCode, body: retryData)
        }
      }
    }
    throw httpError(status: status, body: data)
  }

  /// Lists immediate children of `parentId` via `PROPFIND Depth: 1`. Returns `[]` on `404`.
  public func listChildren(parentId: String) async throws -> [DriveRemoteFile] {
    let folderPath = cleanParent(parentId) ?? ""
    let target = try url(forRelativePath: folderPath, isDirectory: true)
    let req = makeRequest(
      url: target,
      method: "PROPFIND",
      headers: [
        "Depth": "1",
        "Content-Type": "application/xml; charset=utf-8",
      ],
      body: Self.propfindListBody)
    let (data, resp) = try await send(req)
    let status = resp.statusCode
    if status == 404 {
      return []
    }
    if status == 401 || status == 403 {
      throw WebDavError.unauthorized(status: status)
    }
    guard status == 207 || (200..<300).contains(status) else {
      throw httpError(status: status, body: data)
    }

    let entries = try WebDavMultiStatusParser.parse(data)
    let requestPath = Self.normalizeDecodedPath(target.absoluteString)
    let expectedPrefix = requestPath == "/" ? "/" : "\(requestPath)/"
    let trustETagAsMd5 = (etagMd5Trust == .trusted)
    var results: [DriveRemoteFile] = []

    for entry in entries {
      let entryPath = Self.normalizeDecodedPath(entry.href)
      if entryPath == requestPath {
        continue
      }

      let childName: String
      if entryPath.hasPrefix(expectedPrefix) {
        let remainder = String(entryPath.dropFirst(expectedPrefix.count))
        if remainder.isEmpty || remainder.contains("/") {
          continue
        }
        childName = remainder
      } else if !entry.href.hasPrefix("/") && !entry.href.contains("://") {
        let cleanRel = entryPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if cleanRel.isEmpty || cleanRel.contains("/") {
          continue
        }
        childName = cleanRel
      } else {
        if !folderPath.isEmpty && entryPath.hasSuffix("/\(folderPath)") {
          continue
        }
        if folderPath.isEmpty && entryPath == "/" {
          continue
        }
        let leaf = (entryPath as NSString).lastPathComponent
        if leaf.isEmpty || leaf == "/" {
          continue
        }
        childName = leaf
      }

      let childId = folderPath.isEmpty ? childName : "\(folderPath)/\(childName)"
      let mimeType =
        entry.isCollection
        ? GoogleDriveAPI.folderMimeType
        : (entry.contentType?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
          ? entry.contentType!.trimmingCharacters(in: .whitespacesAndNewlines)
          : "application/octet-stream")
      let md5 = (!entry.isCollection && trustETagAsMd5) ? Self.parseMd5FromETag(entry.etag) : nil
      let modMs = Self.parseModifiedTimeMs(entry.lastModified) ?? 0

      results.append(
        DriveRemoteFile(
          id: childId,
          name: childName,
          mimeType: mimeType,
          size: entry.contentLength,
          md5Checksum: md5,
          modifiedTimeMs: modMs,
          parents: folderPath.isEmpty ? [] : [folderPath],
          trashed: false))
    }

    return results
  }

  /// Downloads raw bytes for `fileId` via `GET` and verifies whether any 32-hex `ETag` header
  /// matches the downloaded content MD5.
  public func downloadFile(fileId: String) async throws -> Data {
    let target = try url(forRelativePath: fileId, isDirectory: false)
    let req = makeRequest(url: target, method: "GET")
    let (data, resp) = try await send(req)
    let status = resp.statusCode
    if status == 404 {
      throw WebDavError.notFound(fileId)
    }
    if status == 401 || status == 403 {
      throw WebDavError.unauthorized(status: status)
    }
    guard (200..<300).contains(status) else {
      throw httpError(status: status, body: data)
    }
    if let rawETag = resp.value(forHTTPHeaderField: "ETag") {
      observeETag(rawETag, contentMd5: SyncHashing.md5Hex(data))
    }
    return data
  }

  /// Uploads raw bytes via `PUT` to `existingFileId ?? "\(parentId)/\(name)"`. Always returns the
  /// computed content MD5 as `md5Checksum` (never trusting unverified server metadata ETags), while
  /// learning whether the server's `ETag` matches content MD5 for future `PROPFIND` fast paths.
  public func uploadFile(
    name: String,
    parentId: String,
    existingFileId: String?,
    mimeType: String,
    data: Data,
    modifiedTimeMs: Int64? = nil
  ) async throws -> DriveRemoteFile {
    let parent = cleanParent(parentId)
    let cleanExisting = existingFileId?.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let relPath: String
    if let cleanExisting, !cleanExisting.isEmpty {
      relPath = cleanExisting
    } else {
      relPath = parent.map { "\($0)/\(name)" } ?? name
    }

    let target = try url(forRelativePath: relPath, isDirectory: false)
    let headers = [
      "Content-Type": mimeType,
      "Content-Length": String(data.count),
    ]
    var (respData, resp) = try await send(
      makeRequest(url: target, method: "PUT", headers: headers, body: data))

    if resp.statusCode == 409, let slash = relPath.lastIndex(of: "/") {
      let parentPath = String(relPath[..<slash])
      if !parentPath.isEmpty {
        try await ensureCollection(relPath: parentPath)
        (respData, resp) = try await send(
          makeRequest(url: target, method: "PUT", headers: headers, body: data))
      }
    }

    let status = resp.statusCode
    if status == 401 || status == 403 {
      throw WebDavError.unauthorized(status: status)
    }
    guard (200..<300).contains(status) else {
      throw httpError(status: status, body: respData)
    }

    let contentMd5 = SyncHashing.md5Hex(data)
    observeETag(resp.value(forHTTPHeaderField: "ETag"), contentMd5: contentMd5)
    let effectiveModMs =
      Self.parseModifiedTimeMs(resp.value(forHTTPHeaderField: "Last-Modified"))
      ?? ((modifiedTimeMs ?? 0) > 0 ? modifiedTimeMs! : nowMs())

    return DriveRemoteFile(
      id: relPath,
      name: name,
      mimeType: mimeType,
      size: Int64(data.count),
      md5Checksum: contentMd5,
      modifiedTimeMs: effectiveModMs,
      parents: parent.map { [$0] } ?? [],
      trashed: false)
  }

  /// Deletes `fileId` via `DELETE`, treating `200`, `204`, and `404` as success.
  public func deleteFile(fileId: String) async throws {
    let target = try url(forRelativePath: fileId, isDirectory: false)
    let req = makeRequest(url: target, method: "DELETE")
    let (data, resp) = try await send(req)
    let status = resp.statusCode
    if status == 200 || status == 204 || status == 404 || (200..<300).contains(status) {
      return
    }
    if status == 401 || status == 403 {
      throw WebDavError.unauthorized(status: status)
    }
    throw httpError(status: status, body: data)
  }

  /// `CloudDriveClient` conformance delegating trash to WebDAV `DELETE`.
  public func trashFile(fileId: String) async throws {
    try await deleteFile(fileId: fileId)
  }
}
