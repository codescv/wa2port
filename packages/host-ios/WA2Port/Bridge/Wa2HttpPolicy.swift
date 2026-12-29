import Foundation

/// Uniform HTTP & download security policy for WA2Port iOS (matching Android `Wa2HttpPolicy.java`
/// and TypeScript `http-policy.ts` verbatim):
/// - HTTPS only; cleartext `http://` permitted ONLY for `localhost`, `127.0.0.1`, and `10.0.2.2`.
/// - Rejects embedded userInfo credentials, control chars/CR/LF, and non-HTTP(S) schemes.
/// - Hard-forbids following redirects whenever credential headers (`Authorization`,
///   `x-goog-api-key`, `api-key`, `x-api-key`, `Cookie`, `Proxy-Authorization`) are present.
/// - Refuses HTTPS -> HTTP redirect downgrades and caps credential-free redirects at 5 hops.
public enum Wa2HttpPolicy {
  public static let minTimeoutMs = 1_000
  public static let defaultTimeoutMs = 60_000
  public static let maxTimeoutMs = 300_000
  public static let defaultMaxResponseBytes = 33_554_432  // 32 MiB
  public static let maxAllowedResponseBytes = 67_108_864  // 64 MiB hard ceiling
  public static let maxRedirects = 5

  public static func clampTimeoutMs(_ requested: Int) -> Int {
    guard requested > 0 else { return defaultTimeoutMs }
    return min(maxTimeoutMs, max(minTimeoutMs, requested))
  }

  public static func clampMaxResponseBytes(_ requested: Int) -> Int {
    guard requested > 0 else { return defaultMaxResponseBytes }
    return min(maxAllowedResponseBytes, requested)
  }

  public static let localCleartextHosts: Set<String> = [
    "localhost",
    "127.0.0.1",
    "10.0.2.2",
  ]

  public static let sensitiveHeaderNames: Set<String> = [
    "authorization",
    "x-goog-api-key",
    "api-key",
    "x-api-key",
    "cookie",
    "proxy-authorization",
  ]

  public static let allowedMethods: Set<String> = [
    "GET",
    "POST",
    "PUT",
    "DELETE",
    "PROPFIND",
    "MKCOL",
    "HEAD",
  ]

  public static func hasControlChars(_ value: String) -> Bool {
    for scalar in value.unicodeScalars {
      if scalar.value < 0x20 || scalar.value == 0x7F { return true }
    }
    return false
  }

  public static func validateURL(_ raw: String) throws -> URL {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !hasControlChars(trimmed) else {
      throw CapacitorPluginError("URL is empty or contains control characters", code: "INVALID_URL")
    }
    guard let components = URLComponents(string: trimmed), let url = components.url else {
      throw CapacitorPluginError("Malformed URL", code: "INVALID_URL")
    }
    if components.user != nil || components.password != nil || url.user != nil
      || url.password != nil
    {
      throw CapacitorPluginError(
        "Refusing URL with embedded credentials", code: "USERINFO_FORBIDDEN")
    }
    let scheme = (components.scheme ?? "").lowercased()
    guard scheme == "https" || scheme == "http" else {
      throw CapacitorPluginError(
        "Refusing unsupported URL scheme: \(scheme)", code: "UNSUPPORTED_SCHEME")
    }
    let host = (components.host ?? "").lowercased()
    guard !host.isEmpty else {
      throw CapacitorPluginError("URL missing host", code: "INVALID_URL")
    }
    if scheme == "http" && !localCleartextHosts.contains(host) {
      throw CapacitorPluginError(
        "Cleartext HTTP is only allowed for localhost/127.0.0.1/10.0.2.2 (got \(host))",
        code: "CLEARTEXT_FORBIDDEN")
    }
    return url
  }

  public static func hasCredentialHeaders(_ headers: [String: String]) -> Bool {
    for (k, v) in headers where !v.isEmpty {
      if sensitiveHeaderNames.contains(k.trimmingCharacters(in: .whitespaces).lowercased()) {
        return true
      }
    }
    return false
  }

  public static func validateHeaders(_ headers: [String: String]) throws {
    for (k, v) in headers {
      if k.trimmingCharacters(in: .whitespaces).isEmpty || hasControlChars(k) || hasControlChars(v)
      {
        throw CapacitorPluginError("Invalid HTTP header name or value", code: "INVALID_HEADER")
      }
    }
  }

  public static func validateRedirect(
    from current: URL,
    to nextURL: URL,
    headers: [String: String]
  ) throws -> URL {
    if hasCredentialHeaders(headers) {
      throw CapacitorPluginError(
        "Refusing redirect when credential headers are present",
        code: "REDIRECT_WITH_CREDENTIALS_FORBIDDEN")
    }
    let validated = try validateURL(nextURL.absoluteString)
    if current.scheme?.lowercased() == "https", validated.scheme?.lowercased() != "https" {
      throw CapacitorPluginError(
        "Refusing HTTPS -> HTTP downgrade redirect", code: "HTTPS_DOWNGRADE_FORBIDDEN")
    }
    return validated
  }
}
