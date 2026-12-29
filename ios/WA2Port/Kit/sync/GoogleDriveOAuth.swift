// Copyright 2026 Google LLC

import AuthenticationServices
import CryptoKit
import Foundation
import UIKit

/// Errors produced by Google Drive OAuth and save sync.
public enum GoogleDriveSyncError: Error, LocalizedError, Equatable, Sendable {
  case notSignedIn
  case missingClientId
  case unauthorized
  case cancelled
  case http(status: Int, reason: String?, message: String)
  case badResponse(String)
  case io(String)

  public var errorDescription: String? {
    switch self {
    case .notSignedIn:
      return L10n.tr(.syncErrNotSignedIn)
    case .missingClientId:
      return L10n.tr(.syncErrMissingClientId)
    case .unauthorized:
      return L10n.tr(.syncErrUnauthorized)
    case .cancelled:
      return L10n.tr(.syncErrCancelled)
    case .http(let status, _, let message):
      return L10n.tr(.syncErrHttp, status, message)
    case .badResponse(let detail):
      return L10n.tr(.syncErrBadResponse, detail)
    case .io(let detail):
      return L10n.tr(.syncErrIo, detail)
    }
  }

  /// Parses a Google API JSON error body
  /// `{ "error": { "code", "message", "errors": [{ "reason" }] } }` or an OAuth error body
  /// `{ "error": "...", "error_description": "..." }`.
  public static func from(status: Int, body: Data) -> GoogleDriveSyncError {
    var message = HTTPURLResponse.localizedString(forStatusCode: status)
    var reason: String?
    if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
      if let err = obj["error"] as? [String: Any] {
        message = err["message"] as? String ?? message
        reason = (err["errors"] as? [[String: Any]])?.first?["reason"] as? String
      } else if let errStr = obj["error"] as? String {
        reason = errStr
        message = (obj["error_description"] as? String) ?? errStr
      }
    }
    if status == 401 { return .unauthorized }
    return .http(status: status, reason: reason, message: message)
  }
}

/// Parsed response from `https://oauth2.googleapis.com/token`.
public struct OAuthTokenResponse: Equatable, Sendable {
  public var accessToken: String
  public var refreshToken: String?
  public var expiresAtMs: Int64

  public init(accessToken: String, refreshToken: String?, expiresAtMs: Int64) {
    self.accessToken = accessToken
    self.refreshToken = refreshToken
    self.expiresAtMs = expiresAtMs
  }
}

/// Pure-Swift OAuth 2.0 Authorization Code + PKCE (RFC 7636) helpers for Google iOS OAuth clients.
public struct GoogleDriveOAuthPKCE: Sendable, Equatable {
  public static let scope = "https://www.googleapis.com/auth/drive.file"
  public static let authEndpoint = URL(string: "https://accounts.google.com/o/oauth2/v2/auth")!
  public static let tokenEndpoint = URL(string: "https://oauth2.googleapis.com/token")!
  public static let googleClientSuffix = ".apps.googleusercontent.com"

  public let verifier: String
  public let challenge: String
  public let state: String

  public init(verifier: String? = nil, state: String? = nil) {
    let v = verifier ?? Self.randomURLSafe(byteCount: 48)
    self.verifier = v
    self.challenge = Self.s256(v)
    self.state = state ?? Self.randomURLSafe(byteCount: 16)
  }

  public static func randomURLSafe(byteCount: Int) -> String {
    var rng = SystemRandomNumberGenerator()
    let data = Data((0..<byteCount).map { _ in UInt8.random(in: 0...255, using: &rng) })
    return base64URL(data)
  }

  public static func base64URL(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  /// RFC 7636 S256 code challenge (`BASE64URL-ENCODE(SHA256(ASCII(verifier)))`).
  public static func s256(_ verifier: String) -> String {
    base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
  }

  /// Extracts the client prefix from `<prefix>.apps.googleusercontent.com` (or uses the trimmed
  /// value directly if the suffix is absent).
  public static func clientPrefix(for clientId: String) -> String {
    let trimmed = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "" }
    if trimmed.lowercased().hasSuffix(googleClientSuffix) {
      return String(trimmed.dropLast(googleClientSuffix.count))
    }
    return trimmed
  }

  /// Reverse-DNS callback scheme for a Google iOS OAuth client:
  /// `com.googleusercontent.apps.<prefix>`.
  public static func callbackScheme(clientId: String) -> String {
    let prefix = clientPrefix(for: clientId)
    guard !prefix.isEmpty else { return "" }
    return "com.googleusercontent.apps.\(prefix)"
  }

  /// Reverse-DNS redirect URI for a Google iOS OAuth client:
  /// `com.googleusercontent.apps.<prefix>:/oauth2redirect`.
  public static func redirectURI(clientId: String) -> String {
    let scheme = callbackScheme(clientId: clientId)
    guard !scheme.isEmpty else { return "" }
    return "\(scheme):/oauth2redirect"
  }

  /// RFC 3986 unreserved-only percent encoding for query parameters and form fields.
  public static func percentEncode(_ value: String) -> String {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "-._~")
    return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
  }

  public static func formBody(_ fields: [(String, String)]) -> Data {
    Data(
      fields.map { "\(percentEncode($0.0))=\(percentEncode($0.1))" }
        .joined(separator: "&").utf8)
  }

  /// Builds the Google OAuth 2.0 authorization URL with PKCE S256 and `drive.file` scope.
  public func authorizationURL(clientId: String, redirectURI: String? = nil) throws -> URL {
    let trimmedId = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedId.isEmpty else { throw GoogleDriveSyncError.missingClientId }
    let redirect = redirectURI ?? Self.redirectURI(clientId: trimmedId)
    var components = URLComponents(url: Self.authEndpoint, resolvingAgainstBaseURL: false)!
    components.queryItems = [
      URLQueryItem(name: "client_id", value: trimmedId),
      URLQueryItem(name: "redirect_uri", value: redirect),
      URLQueryItem(name: "response_type", value: "code"),
      URLQueryItem(name: "scope", value: Self.scope),
      URLQueryItem(name: "code_challenge", value: challenge),
      URLQueryItem(name: "code_challenge_method", value: "S256"),
      URLQueryItem(name: "state", value: state),
      URLQueryItem(name: "access_type", value: "offline"),
      URLQueryItem(name: "prompt", value: "consent"),
    ]
    guard let url = components.url else {
      throw GoogleDriveSyncError.badResponse("Failed to construct OAuth authorization URL")
    }
    return url
  }

  /// Extracts and validates the authorization `code` from the redirect callback URL.
  public func extractCode(fromRedirectURL url: URL) throws -> String {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    if let err = items.first(where: { $0.name == "error" })?.value {
      if err == "access_denied" { throw GoogleDriveSyncError.cancelled }
      let desc = items.first(where: { $0.name == "error_description" })?.value ?? err
      throw GoogleDriveSyncError.http(status: 400, reason: err, message: desc)
    }
    guard items.first(where: { $0.name == "state" })?.value == state else {
      throw GoogleDriveSyncError.badResponse("OAuth state mismatch")
    }
    guard let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
      throw GoogleDriveSyncError.badResponse("Missing authorization code in redirect")
    }
    return code
  }

  public func tokenExchangeRequest(
    code: String,
    clientId: String,
    clientSecret: String = "",
    redirectURI: String? = nil
  ) -> URLRequest {
    let trimmedId = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
    let redirect = redirectURI ?? Self.redirectURI(clientId: trimmedId)
    var req = URLRequest(url: Self.tokenEndpoint)
    req.httpMethod = "POST"
    req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    var fields: [(String, String)] = [
      ("grant_type", "authorization_code"),
      ("code", code),
      ("client_id", trimmedId),
      ("redirect_uri", redirect),
      ("code_verifier", verifier),
    ]
    let trimmedSecret = clientSecret.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmedSecret.isEmpty {
      fields.append(("client_secret", trimmedSecret))
    }
    req.httpBody = Self.formBody(fields)
    return req
  }

  public static func refreshRequest(
    refreshToken: String,
    clientId: String,
    clientSecret: String = ""
  ) -> URLRequest {
    let trimmedId = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
    var req = URLRequest(url: tokenEndpoint)
    req.httpMethod = "POST"
    req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    var fields: [(String, String)] = [
      ("grant_type", "refresh_token"),
      ("refresh_token", refreshToken),
      ("client_id", trimmedId),
    ]
    let trimmedSecret = clientSecret.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmedSecret.isEmpty {
      fields.append(("client_secret", trimmedSecret))
    }
    req.httpBody = formBody(fields)
    return req
  }

  public static func parseTokenResponse(_ data: Data, now: Date = Date()) throws
    -> OAuthTokenResponse
  {
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw GoogleDriveSyncError.badResponse("Token response is not a JSON object")
    }
    if let err = obj["error"] as? String {
      let desc = obj["error_description"] as? String ?? err
      throw GoogleDriveSyncError.http(status: 400, reason: err, message: desc)
    }
    guard let access = obj["access_token"] as? String, !access.isEmpty else {
      throw GoogleDriveSyncError.badResponse("Token response missing access_token")
    }
    let expiresIn = (obj["expires_in"] as? NSNumber)?.doubleValue ?? 3600.0
    let expiresAtMs = Int64(((now.timeIntervalSince1970 + expiresIn) * 1000.0).rounded())
    let refresh = (obj["refresh_token"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    return OAuthTokenResponse(
      accessToken: access, refreshToken: refresh, expiresAtMs: expiresAtMs)
  }
}

/// Injectable HTTP transport so OAuth token exchange, refresh, and Drive REST v3 calls are
/// unit-testable offline.
public protocol DriveHTTPTransport: Sendable {
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct URLSessionDriveTransport: DriveHTTPTransport {
  private let session: URLSession

  public init(session: URLSession = .shared) {
    self.session = session
  }

  public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else {
      throw GoogleDriveSyncError.badResponse("Non-HTTP response")
    }
    return (data, http)
  }
}

/// Supplies valid OAuth bearer tokens, refreshing expired tokens automatically.
public protocol DriveTokenProvider: Sendable {
  func accessToken(forceRefresh: Bool) async throws -> String
}

/// Actor managing OAuth bearer tokens with 60-second expiry skew and single-flight refresh.
public actor GoogleDriveTokenManager: DriveTokenProvider {
  public static let expirySkewMs: Int64 = 60_000

  private let secretStore: SyncSecretStore
  private let transport: DriveHTTPTransport
  private let now: @Sendable () -> Date
  private var inFlightRefresh: Task<String, Error>?

  public init(
    secretStore: SyncSecretStore,
    transport: DriveHTTPTransport = URLSessionDriveTransport(),
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.secretStore = secretStore
    self.transport = transport
    self.now = now
  }

  public func accessToken(forceRefresh: Bool = false) async throws -> String {
    let creds = secretStore.loadCredentials()
    let nowMs = Int64((now().timeIntervalSince1970 * 1000.0).rounded())
    let isExpired = creds.expiresAtMs > 0 && nowMs >= creds.expiresAtMs - Self.expirySkewMs

    if !forceRefresh && !creds.accessToken.isEmpty && !isExpired {
      return creds.accessToken
    }

    if let existing = inFlightRefresh {
      return try await existing.value
    }

    guard creds.canRefresh else {
      if creds.accessToken.isEmpty { throw GoogleDriveSyncError.notSignedIn }
      if forceRefresh || isExpired { throw GoogleDriveSyncError.unauthorized }
      return creds.accessToken
    }

    let originalRefreshToken = creds.refreshToken
    let task = Task<String, Error> { [transport, secretStore, now] in
      let request = GoogleDriveOAuthPKCE.refreshRequest(
        refreshToken: originalRefreshToken,
        clientId: creds.clientId,
        clientSecret: creds.clientSecret)
      let (data, response) = try await transport.send(request)
      guard (200..<300).contains(response.statusCode) else {
        if response.statusCode == 400 || response.statusCode == 401 {
          throw GoogleDriveSyncError.unauthorized
        }
        throw GoogleDriveSyncError.from(status: response.statusCode, body: data)
      }
      let parsed = try GoogleDriveOAuthPKCE.parseTokenResponse(data, now: now())
      var updated = secretStore.loadCredentials()
      guard !updated.refreshToken.isEmpty, updated.refreshToken == originalRefreshToken else {
        throw GoogleDriveSyncError.notSignedIn
      }
      updated.accessToken = parsed.accessToken
      if let newRefresh = parsed.refreshToken, !newRefresh.isEmpty {
        updated.refreshToken = newRefresh
      }
      updated.expiresAtMs = parsed.expiresAtMs
      secretStore.saveCredentials(updated)
      return parsed.accessToken
    }

    inFlightRefresh = task
    defer { inFlightRefresh = nil }
    return try await task.value
  }

  /// Cancels any active token refresh task (called on sign-out).
  public func cancelInFlightRefresh() {
    inFlightRefresh?.cancel()
    inFlightRefresh = nil
  }

  /// Exchanges an OAuth authorization code for tokens and persists them to `secretStore`.
  public func exchangeCode(
    _ code: String,
    pkce: GoogleDriveOAuthPKCE,
    clientId: String,
    clientSecret: String = ""
  ) async throws -> SyncCredentials {
    let trimmedId = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedId.isEmpty else { throw GoogleDriveSyncError.missingClientId }
    let request = pkce.tokenExchangeRequest(
      code: code, clientId: trimmedId, clientSecret: clientSecret)
    let (data, response) = try await transport.send(request)
    guard (200..<300).contains(response.statusCode) else {
      throw GoogleDriveSyncError.from(status: response.statusCode, body: data)
    }
    let parsed = try GoogleDriveOAuthPKCE.parseTokenResponse(data, now: now())
    var creds = secretStore.loadCredentials()
    creds.clientId = trimmedId
    creds.clientSecret = clientSecret.trimmingCharacters(in: .whitespacesAndNewlines)
    creds.accessToken = parsed.accessToken
    if let refresh = parsed.refreshToken, !refresh.isEmpty {
      creds.refreshToken = refresh
    }
    creds.expiresAtMs = parsed.expiresAtMs
    secretStore.saveCredentials(creds)
    return creds
  }
}

/// Abstract browser authorization presenter so sign-in can be tested without UIKit windows.
@MainActor
public protocol OAuthBrowserAuthorizer: AnyObject {
  func authorize(url: URL, callbackScheme: String) async throws -> URL
}

/// Presents `ASWebAuthenticationSession` for Google OAuth 2.0 PKCE on iOS.
@MainActor
public final class ASWebAuthBrowserAuthorizer: NSObject, OAuthBrowserAuthorizer,
  ASWebAuthenticationPresentationContextProviding
{
  private var activeSession: ASWebAuthenticationSession?

  public override init() {
    super.init()
  }

  public func authorize(url: URL, callbackScheme: String) async throws -> URL {
    try await withCheckedThrowingContinuation { continuation in
      let session = ASWebAuthenticationSession(
        url: url, callbackURLScheme: callbackScheme
      ) { [weak self] callbackURL, error in
        Task { @MainActor in
          self?.activeSession = nil
        }
        if let callbackURL {
          continuation.resume(returning: callbackURL)
        } else if let authError = error as? ASWebAuthenticationSessionError,
          authError.code == .canceledLogin
        {
          continuation.resume(throwing: GoogleDriveSyncError.cancelled)
        } else if let error {
          continuation.resume(throwing: error)
        } else {
          continuation.resume(throwing: GoogleDriveSyncError.cancelled)
        }
      }
      session.presentationContextProvider = self
      session.prefersEphemeralWebBrowserSession = false
      self.activeSession = session
      if !session.start() {
        self.activeSession = nil
        continuation.resume(
          throwing: GoogleDriveSyncError.badResponse("Failed to start authentication session"))
      }
    }
  }

  public nonisolated func presentationAnchor(for session: ASWebAuthenticationSession)
    -> ASPresentationAnchor
  {
    MainActor.assumeIsolated {
      UIApplication.shared.connectedScenes
        .compactMap { ($0 as? UIWindowScene)?.keyWindow }
        .first ?? ASPresentationAnchor()
    }
  }
}
