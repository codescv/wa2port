import CryptoKit
import Foundation

/// Dedicated `URLSession` delegate client backing `Wa2Native.httpRequest`,
/// `Wa2Native.downloadFile`, and `Wa2Native.cancelDownload` on iOS.
///
/// Security invariants:
/// - Never logs headers or request/response bodies.
/// - `httpRequest`: refuses redirects when `followRedirects == false` OR credential headers are
///   present; enforces streaming `maxResponseBytes` ceiling and HTTPS/localhost policy.
/// - `downloadFile`: streams directly to `<dest>.part` (supports Range resume, <= 5 HTTPS-only
///   redirects ONLY when no credential headers are present, exact size + optional SHA-256 verify,
///   and atomic rename).
public final class Wa2HttpSessionClient: @unchecked Sendable {
  public struct HttpResult: Sendable {
    public let status: Int
    public let headers: [String: String]
    public let bodyBytes: Data
  }

  public struct DownloadResult: Sendable {
    public let size: Int64
    public let sha256: String
  }

  private final class ActiveDownload: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    private weak var task: URLSessionTask?

    var isCancelled: Bool {
      lock.withLock { cancelled }
    }

    func attach(_ task: URLSessionTask) {
      let shouldCancel = lock.withLock { () -> Bool in
        self.task = task
        return cancelled
      }
      if shouldCancel { task.cancel() }
    }

    func cancel() {
      let t = lock.withLock { () -> URLSessionTask? in
        cancelled = true
        let cur = task
        task = nil
        return cur
      }
      t?.cancel()
    }
  }

  private let lock = NSLock()
  private var activeDownloads: [String: ActiveDownload] = [:]

  public init() {}

  public func cancelDownload(transferId: String) -> Bool {
    let entry = lock.withLock { activeDownloads.removeValue(forKey: transferId) }
    guard let entry else { return false }
    entry.cancel()
    return true
  }

  public func cancelAll() {
    let entries = lock.withLock { () -> [ActiveDownload] in
      let all = Array(activeDownloads.values)
      activeDownloads.removeAll()
      return all
    }
    for e in entries { e.cancel() }
  }

  // MARK: - httpRequest

  public func executeRequest(
    method: String,
    rawUrl: String,
    headers: [String: String],
    bodyBytes: Data?,
    followRedirects: Bool,
    timeoutMs: Int,
    maxResponseBytes: Int
  ) async throws -> HttpResult {
    let upperMethod = method.trimmingCharacters(in: .whitespaces).uppercased()
    guard Wa2HttpPolicy.allowedMethods.contains(upperMethod) else {
      throw CapacitorPluginError("Unsupported HTTP method: \(upperMethod)", code: "INVALID_METHOD")
    }
    try Wa2HttpPolicy.validateHeaders(headers)
    let hasCreds = Wa2HttpPolicy.hasCredentialHeaders(headers)
    if followRedirects && hasCreds {
      throw CapacitorPluginError(
        "Following redirects is forbidden when credential headers are present",
        code: "REDIRECT_WITH_CREDENTIALS_FORBIDDEN")
    }
    let url = try Wa2HttpPolicy.validateURL(rawUrl)
    let clampedTimeoutMs = Wa2HttpPolicy.clampTimeoutMs(timeoutMs)
    let effectiveTimeout = Double(clampedTimeoutMs) / 1000.0
    let effectiveMax = Wa2HttpPolicy.clampMaxResponseBytes(maxResponseBytes)

    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: effectiveTimeout)
    request.httpMethod = upperMethod
    for (k, v) in headers {
      request.setValue(v, forHTTPHeaderField: k)
    }
    if let bodyBytes {
      request.httpBody = bodyBytes
    } else if upperMethod == "POST" || upperMethod == "PUT" {
      request.httpBody = Data()
    }

    let delegate = HttpRequestDelegate(
      initialURL: url,
      requestHeaders: headers,
      followRedirects: followRedirects && !hasCreds,
      maxResponseBytes: effectiveMax
    )
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = effectiveTimeout
    config.timeoutIntervalForResource = effectiveTimeout
    config.httpShouldSetCookies = false
    config.httpCookieAcceptPolicy = .never
    config.urlCache = nil

    let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }

    return try await withCheckedThrowingContinuation { continuation in
      delegate.start(session: session, request: request, continuation: continuation)
    }
  }

  // MARK: - downloadFile

  public func downloadFile(
    transferId: String,
    rawUrl: String,
    destURL: URL,
    resume: Bool,
    expectedSize: Int64,
    expectedSha256: String?,
    headers: [String: String],
    onProgress: @escaping @Sendable (Int64, Int64) -> Void
  ) async throws -> DownloadResult {
    try Wa2HttpPolicy.validateHeaders(headers)
    let hasCreds = Wa2HttpPolicy.hasCredentialHeaders(headers)
    let startURL = try Wa2HttpPolicy.validateURL(rawUrl)

    let normalizedExpectedSha = expectedSha256?.trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    if let sha = normalizedExpectedSha, !sha.isEmpty {
      guard sha.count == 64, sha.allSatisfy({ $0.isHexDigit }) else {
        throw CapacitorPluginError("Invalid expected SHA-256 digest", code: "INVALID_SHA256")
      }
    }

    let fm = FileManager.default
    let parentDir = destURL.deletingLastPathComponent()
    try fm.createDirectory(at: parentDir, withIntermediateDirectories: true)

    let partURL = parentDir.appendingPathComponent(destURL.lastPathComponent + ".part")
    let etagURL = parentDir.appendingPathComponent(destURL.lastPathComponent + ".part.etag")
    let hasExpectedSha = (normalizedExpectedSha?.isEmpty == false)
    var existingBytes: Int64 = 0
    if resume, fm.fileExists(atPath: partURL.path),
      let attrs = try? fm.attributesOfItem(atPath: partURL.path),
      let len = (attrs[.size] as? NSNumber)?.int64Value, len > 0
    {
      if expectedSize <= 0 || len <= expectedSize {
        existingBytes = len
      } else {
        try? fm.removeItem(at: partURL)
        try? fm.removeItem(at: etagURL)
      }
    } else {
      if fm.fileExists(atPath: partURL.path) {
        try? fm.removeItem(at: partURL)
      }
      if fm.fileExists(atPath: etagURL.path) {
        try? fm.removeItem(at: etagURL)
      }
    }

    // Fast path: resumed .part already matches expectedSize -> ONLY finalize when verified by SHA-256.
    if resume, expectedSize > 0, existingBytes == expectedSize {
      if hasExpectedSha {
        let sha = try Self.sha256OfFile(partURL)
        do {
          try Self.verifySha256(actual: sha, expected: normalizedExpectedSha)
        } catch {
          try? fm.removeItem(at: partURL)
          try? fm.removeItem(at: etagURL)
          throw error
        }
        try Self.atomicReplace(from: partURL, to: destURL)
        try? fm.removeItem(at: etagURL)
        onProgress(expectedSize, expectedSize)
        return DownloadResult(size: expectedSize, sha256: sha)
      }
      // Without SHA-256 we cannot trust a pre-existing complete .part; restart cleanly.
      existingBytes = 0
      try? fm.removeItem(at: partURL)
      try? fm.removeItem(at: etagURL)
    }

    let handle = ActiveDownload()
    let prev = lock.withLock { () -> ActiveDownload? in
      let old = activeDownloads[transferId]
      activeDownloads[transferId] = handle
      return old
    }
    prev?.cancel()

    defer {
      lock.withLock {
        if activeDownloads[transferId] === handle {
          activeDownloads.removeValue(forKey: transferId)
        }
      }
    }

    var written: Int64 = 0
    var sha = ""
    for attempt in 0..<2 {
      let savedIfRange = existingBytes > 0 ? Self.readSmallTokenFile(etagURL) : nil
      var request = URLRequest(
        url: startURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
      request.httpMethod = "GET"
      var hasExplicitIfRange = false
      for (k, v) in headers {
        if k.caseInsensitiveCompare("If-Range") == .orderedSame { hasExplicitIfRange = true }
        request.setValue(v, forHTTPHeaderField: k)
      }
      request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
      if existingBytes > 0 {
        request.setValue("bytes=\(existingBytes)-", forHTTPHeaderField: "Range")
        if let savedIfRange, !hasExplicitIfRange {
          request.setValue(savedIfRange, forHTTPHeaderField: "If-Range")
        }
      }

      let delegate = FileDownloadDelegate(
        initialURL: startURL,
        requestHeaders: headers,
        allowRedirects: !hasCreds,
        partURL: partURL,
        etagURL: etagURL,
        existingBytes: existingBytes,
        expectedSize: expectedSize,
        canRestartFromZero: attempt == 0 && existingBytes > 0,
        activeHandle: handle,
        onProgress: onProgress
      )
      let config = URLSessionConfiguration.ephemeral
      config.timeoutIntervalForRequest = 60
      config.httpShouldSetCookies = false
      config.httpCookieAcceptPolicy = .never
      config.urlCache = nil

      let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
      do {
        let pair = try await withCheckedThrowingContinuation {
          (continuation: CheckedContinuation<(Int64, String), Error>) in
          delegate.start(session: session, request: request, continuation: continuation)
        }
        session.finishTasksAndInvalidate()
        written = pair.0
        sha = pair.1
        break
      } catch is RestartFromZeroError {
        session.finishTasksAndInvalidate()
        existingBytes = 0
        try? fm.removeItem(at: partURL)
        try? fm.removeItem(at: etagURL)
        continue
      } catch {
        session.finishTasksAndInvalidate()
        throw error
      }
    }

    if expectedSize > 0, written != expectedSize {
      throw CapacitorPluginError(
        "Incomplete download (\(written) of \(expectedSize) bytes)", code: "INCOMPLETE_DOWNLOAD")
    }
    do {
      try Self.verifySha256(actual: sha, expected: normalizedExpectedSha)
    } catch {
      try? fm.removeItem(at: partURL)
      try? fm.removeItem(at: etagURL)
      throw error
    }
    try Self.atomicReplace(from: partURL, to: destURL)
    try? fm.removeItem(at: etagURL)
    onProgress(written, expectedSize > 0 ? expectedSize : written)
    return DownloadResult(size: written, sha256: sha)
  }

  fileprivate static func sha256OfFile(_ url: URL) throws -> String {
    let fh = try FileHandle(forReadingFrom: url)
    defer { try? fh.close() }
    var hasher = SHA256()
    while true {
      let chunk = try fh.read(upToCount: 64 * 1024)
      guard let chunk, !chunk.isEmpty else { break }
      hasher.update(data: chunk)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  fileprivate static func feedFileToHasher(_ url: URL, hasher: inout SHA256) throws {
    let fh = try FileHandle(forReadingFrom: url)
    defer { try? fh.close() }
    while true {
      let chunk = try fh.read(upToCount: 64 * 1024)
      guard let chunk, !chunk.isEmpty else { break }
      hasher.update(data: chunk)
    }
  }

  fileprivate static func verifySha256(actual: String, expected: String?) throws {
    guard let expected, !expected.isEmpty else { return }
    let a = Array(actual.utf8)
    let b = Array(expected.utf8)
    guard a.count == b.count else {
      throw CapacitorPluginError("Download SHA-256 verification failed", code: "SHA256_MISMATCH")
    }
    var diff: UInt8 = 0
    for i in 0..<a.count { diff |= a[i] ^ b[i] }
    if diff != 0 {
      throw CapacitorPluginError("Download SHA-256 verification failed", code: "SHA256_MISMATCH")
    }
  }

  fileprivate struct ContentRange: Sendable {
    let start: Int64
    let end: Int64
    let total: Int64  // -1 if '*'
  }

  fileprivate struct RestartFromZeroError: Error {}

  fileprivate static func parseContentRange(_ header: String?) -> ContentRange? {
    guard let raw = header?.trimmingCharacters(in: .whitespacesAndNewlines),
      raw.lowercased().hasPrefix("bytes ")
    else { return nil }
    let rest = raw.dropFirst(6).trimmingCharacters(in: .whitespaces)
    guard let dash = rest.firstIndex(of: "-"),
      let slash = rest.firstIndex(of: "/"),
      dash > rest.startIndex,
      slash > rest.index(after: dash)
    else { return nil }
    let startStr = rest[rest.startIndex..<dash].trimmingCharacters(in: .whitespaces)
    let endStr = rest[rest.index(after: dash)..<slash].trimmingCharacters(in: .whitespaces)
    let totalStr = rest[rest.index(after: slash)...].trimmingCharacters(in: .whitespaces)
    guard let start = Int64(startStr), let end = Int64(endStr), start >= 0, end >= start else {
      return nil
    }
    let total: Int64
    if totalStr == "*" {
      total = -1
    } else if let parsedTotal = Int64(totalStr), parsedTotal > end {
      total = parsedTotal
    } else {
      return nil
    }
    return ContentRange(start: start, end: end, total: total)
  }

  fileprivate static func pickIfRangeValidator(etag: String?, lastModified: String?) -> String? {
    if let etag {
      let t = etag.trimmingCharacters(in: .whitespacesAndNewlines)
      // RFC 9110 §13.1.5: If-Range requires a strong validator (never weak W/ ETags).
      if !t.isEmpty, !t.hasPrefix("W/"), !Wa2HttpPolicy.hasControlChars(t) {
        return t
      }
    }
    if let lastModified {
      let lm = lastModified.trimmingCharacters(in: .whitespacesAndNewlines)
      if !lm.isEmpty, !Wa2HttpPolicy.hasControlChars(lm) {
        return lm
      }
    }
    return nil
  }

  fileprivate static func readSmallTokenFile(_ url: URL) -> String? {
    guard let data = try? Data(contentsOf: url), !data.isEmpty, data.count <= 512 else {
      return nil
    }
    let s = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    return s.isEmpty || Wa2HttpPolicy.hasControlChars(s) ? nil : s
  }

  fileprivate static func writeSmallTokenFile(_ url: URL, value: String) {
    try? Data(value.utf8).write(to: url, options: .atomic)
  }

  fileprivate static func atomicReplace(from src: URL, to dst: URL) throws {
    let fm = FileManager.default
    if fm.fileExists(atPath: dst.path) {
      _ = try fm.replaceItemAt(dst, withItemAt: src)
    } else {
      try fm.moveItem(at: src, to: dst)
    }
  }

  // MARK: - HttpRequestDelegate

  private final class HttpRequestDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var currentURL: URL
    private let requestHeaders: [String: String]
    private let followRedirects: Bool
    private let maxResponseBytes: Int
    private var redirectCount = 0
    private var responseStatus = 0
    private var responseHeaders: [String: String] = [:]
    private var body = Data()
    private var policyError: Error?
    private var continuation: CheckedContinuation<HttpResult, Error>?

    init(
      initialURL: URL,
      requestHeaders: [String: String],
      followRedirects: Bool,
      maxResponseBytes: Int
    ) {
      self.currentURL = initialURL
      self.requestHeaders = requestHeaders
      self.followRedirects = followRedirects
      self.maxResponseBytes = maxResponseBytes
      super.init()
    }

    func start(
      session: URLSession,
      request: URLRequest,
      continuation: CheckedContinuation<HttpResult, Error>
    ) {
      lock.withLock { self.continuation = continuation }
      let task = session.dataTask(with: request)
      task.resume()
    }

    func urlSession(
      _ session: URLSession,
      task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest,
      completionHandler: @escaping (URLRequest?) -> Void
    ) {
      if !followRedirects {
        completionHandler(nil)
        return
      }
      let nextDecision: URLRequest? = lock.withLock {
        redirectCount += 1
        if redirectCount > Wa2HttpPolicy.maxRedirects {
          policyError = CapacitorPluginError(
            "Too many redirects (>\(Wa2HttpPolicy.maxRedirects))", code: "TOO_MANY_REDIRECTS")
          return nil
        }
        guard let nextURL = request.url else {
          policyError = CapacitorPluginError("Redirect missing target URL", code: "INVALID_REDIRECT")
          return nil
        }
        do {
          let validated = try Wa2HttpPolicy.validateRedirect(
            from: currentURL, to: nextURL, headers: requestHeaders)
          currentURL = validated
          var sanitized = request
          sanitized.url = validated
          return sanitized
        } catch {
          policyError = error
          return nil
        }
      }
      if nextDecision == nil, lock.withLock({ policyError != nil }) {
        task.cancel()
        completionHandler(nil)
        return
      }
      completionHandler(nextDecision)
    }

    func urlSession(
      _ session: URLSession,
      dataTask: URLSessionDataTask,
      didReceive response: URLResponse,
      completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
      guard let http = response as? HTTPURLResponse else {
        completionHandler(.allow)
        return
      }
      var lower: [String: String] = [:]
      for (k, v) in http.allHeaderFields {
        lower["\(k)".lowercased()] = "\(v)"
      }
      let tooLarge = http.expectedContentLength > Int64(maxResponseBytes)
      lock.withLock {
        responseStatus = http.statusCode
        responseHeaders = lower
        if tooLarge {
          policyError = CapacitorPluginError(
            "HTTP response exceeded maxResponseBytes (\(maxResponseBytes))",
            code: "RESPONSE_TOO_LARGE")
        }
      }
      completionHandler(tooLarge ? .cancel : .allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
      let exceeded = lock.withLock { () -> Bool in
        if body.count + data.count > maxResponseBytes {
          policyError = CapacitorPluginError(
            "HTTP response exceeded maxResponseBytes (\(maxResponseBytes))",
            code: "RESPONSE_TOO_LARGE")
          return true
        }
        body.append(data)
        return false
      }
      if exceeded { dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
      let outcome = lock.withLock {
        () -> (CheckedContinuation<HttpResult, Error>?, Result<HttpResult, Error>) in
        let cont = continuation
        continuation = nil
        if let policyError { return (cont, .failure(policyError)) }
        if let error {
          return (cont, .failure(CapacitorPluginError(VibeLogRedactor.redact(error.localizedDescription))))
        }
        return (
          cont,
          .success(HttpResult(status: responseStatus, headers: responseHeaders, bodyBytes: body))
        )
      }
      if let cont = outcome.0 {
        switch outcome.1 {
        case .success(let res): cont.resume(returning: res)
        case .failure(let err): cont.resume(throwing: err)
        }
      }
    }
  }

  // MARK: - FileDownloadDelegate

  private final class FileDownloadDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var currentURL: URL
    private let requestHeaders: [String: String]
    private let allowRedirects: Bool
    private let partURL: URL
    private let etagURL: URL
    private let existingBytes: Int64
    private let expectedSize: Int64
    private let canRestartFromZero: Bool
    private let activeHandle: ActiveDownload
    private let onProgress: @Sendable (Int64, Int64) -> Void

    private var redirectCount = 0
    private var fileHandle: FileHandle?
    private var hasher = SHA256()
    private var writtenBytes: Int64 = 0
    private var totalBytes: Int64 = -1
    private var lastProgressTime: CFAbsoluteTime = 0
    private var failure: Error?
    private var continuation: CheckedContinuation<(Int64, String), Error>?

    init(
      initialURL: URL,
      requestHeaders: [String: String],
      allowRedirects: Bool,
      partURL: URL,
      etagURL: URL,
      existingBytes: Int64,
      expectedSize: Int64,
      canRestartFromZero: Bool,
      activeHandle: ActiveDownload,
      onProgress: @escaping @Sendable (Int64, Int64) -> Void
    ) {
      self.currentURL = initialURL
      self.requestHeaders = requestHeaders
      self.allowRedirects = allowRedirects
      self.partURL = partURL
      self.etagURL = etagURL
      self.existingBytes = existingBytes
      self.expectedSize = expectedSize
      self.canRestartFromZero = canRestartFromZero
      self.activeHandle = activeHandle
      self.onProgress = onProgress
      super.init()
    }

    func start(
      session: URLSession,
      request: URLRequest,
      continuation: CheckedContinuation<(Int64, String), Error>
    ) {
      lock.withLock { self.continuation = continuation }
      let task = session.dataTask(with: request)
      activeHandle.attach(task)
      task.resume()
    }

    func urlSession(
      _ session: URLSession,
      task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest,
      completionHandler: @escaping (URLRequest?) -> Void
    ) {
      let nextDecision: URLRequest? = lock.withLock {
        if !allowRedirects {
          failure = CapacitorPluginError(
            "Refusing redirect when credential headers are present",
            code: "REDIRECT_WITH_CREDENTIALS_FORBIDDEN")
          return nil
        }
        redirectCount += 1
        if redirectCount > Wa2HttpPolicy.maxRedirects {
          failure = CapacitorPluginError(
            "Too many redirects (>\(Wa2HttpPolicy.maxRedirects))", code: "TOO_MANY_REDIRECTS")
          return nil
        }
        guard let nextURL = request.url else {
          failure = CapacitorPluginError("Redirect missing target URL", code: "INVALID_REDIRECT")
          return nil
        }
        do {
          let validated = try Wa2HttpPolicy.validateRedirect(
            from: currentURL, to: nextURL, headers: requestHeaders)
          currentURL = validated
          var sanitized = request
          sanitized.url = validated
          return sanitized
        } catch {
          failure = error
          return nil
        }
      }
      if nextDecision == nil {
        task.cancel()
      }
      completionHandler(nextDecision)
    }

    func urlSession(
      _ session: URLSession,
      dataTask: URLSessionDataTask,
      didReceive response: URLResponse,
      completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
      guard let http = response as? HTTPURLResponse else {
        lock.withLock { failure = CapacitorPluginError("Invalid HTTP response") }
        completionHandler(.cancel)
        return
      }
      let status = http.statusCode
      if status == 416, canRestartFromZero {
        lock.withLock { failure = RestartFromZeroError() }
        completionHandler(.cancel)
        return
      }
      guard status == 200 || status == 206 else {
        lock.withLock { failure = CapacitorPluginError("Download failed (HTTP \(status))") }
        completionHandler(.cancel)
        return
      }

      if status == 206, existingBytes > 0 {
        let cr = Wa2HttpSessionClient.parseContentRange(
          http.value(forHTTPHeaderField: "Content-Range"))
        let aligned =
          cr != nil && cr!.start == existingBytes
          && (expectedSize <= 0 || cr!.total <= 0 || cr!.total == expectedSize)
        if !aligned {
          lock.withLock {
            failure =
              canRestartFromZero
              ? RestartFromZeroError()
              : CapacitorPluginError("Misaligned HTTP 206 Content-Range on resume")
          }
          completionHandler(.cancel)
          return
        }
      }

      if let validator = Wa2HttpSessionClient.pickIfRangeValidator(
        etag: http.value(forHTTPHeaderField: "ETag"),
        lastModified: http.value(forHTTPHeaderField: "Last-Modified"))
      {
        Wa2HttpSessionClient.writeSmallTokenFile(etagURL, value: validator)
      } else if status == 200 {
        try? FileManager.default.removeItem(at: etagURL)
      }

      let ok = lock.withLock { () -> Bool in
        let appending = (status == 206 && existingBytes > 0)
        do {
          let fm = FileManager.default
          if appending {
            try Wa2HttpSessionClient.feedFileToHasher(partURL, hasher: &hasher)
            let fh = try FileHandle(forWritingTo: partURL)
            try fh.seekToEnd()
            fileHandle = fh
            writtenBytes = existingBytes
          } else {
            if fm.fileExists(atPath: partURL.path) {
              try fm.removeItem(at: partURL)
            }
            fm.createFile(atPath: partURL.path, contents: nil)
            fileHandle = try FileHandle(forWritingTo: partURL)
            writtenBytes = 0
          }
          let contentLen = http.expectedContentLength
          totalBytes =
            expectedSize > 0
            ? expectedSize : (contentLen > 0 ? writtenBytes + contentLen : -1)
          return true
        } catch {
          failure = error
          return false
        }
      }
      completionHandler(ok ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
      if activeHandle.isCancelled {
        dataTask.cancel()
        return
      }
      var notify: (Int64, Int64)?
      let shouldCancel = lock.withLock { () -> Bool in
        guard let fh = fileHandle else { return true }
        do {
          try fh.write(contentsOf: data)
          hasher.update(data: data)
          writtenBytes += Int64(data.count)
          if expectedSize > 0, writtenBytes > expectedSize {
            failure = CapacitorPluginError(
              "Downloaded bytes exceeded expectedSize (\(expectedSize))", code: "SIZE_EXCEEDED")
            return true
          }
          let now = CFAbsoluteTimeGetCurrent()
          if now - lastProgressTime >= 0.15 || (totalBytes > 0 && writtenBytes >= totalBytes) {
            lastProgressTime = now
            notify = (writtenBytes, totalBytes)
          }
          return false
        } catch {
          failure = error
          return true
        }
      }
      if let (b, t) = notify {
        onProgress(b, t)
      }
      if shouldCancel { dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
      let outcome = lock.withLock {
        () -> (CheckedContinuation<(Int64, String), Error>?, Result<(Int64, String), Error>) in
        try? fileHandle?.synchronize()
        try? fileHandle?.close()
        fileHandle = nil
        let cont = continuation
        continuation = nil

        if activeHandle.isCancelled {
          return (cont, .failure(CapacitorPluginError("Download cancelled", code: "CANCELLED")))
        }
        if let failure {
          return (cont, .failure(failure))
        }
        if let error {
          return (cont, .failure(CapacitorPluginError(VibeLogRedactor.redact(error.localizedDescription))))
        }
        let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return (cont, .success((writtenBytes, digest)))
      }
      if let cont = outcome.0 {
        switch outcome.1 {
        case .success(let pair): cont.resume(returning: pair)
        case .failure(let err): cont.resume(throwing: err)
        }
      }
    }
  }
}
