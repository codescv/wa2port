/**
 * Shared RSA service-account fixture (port of `ServiceAccountJwtTest` companion): a WebCrypto
 * RSASSA-PKCS1-v1_5 2048-bit key pair and a Google-style SA JSON (newlines escaped as `\n`).
 */
import { webcrypto } from 'node:crypto';
import { base64Encode } from '../../util/base64.js';

type WebCryptoKey = webcrypto.CryptoKey;

export interface SaFixture {
  readonly publicKey: WebCryptoKey;
  readonly pkcs8: Uint8Array;
  pem(): string;
  saJson(tokenUri?: string): string;
}

let fixture: Promise<SaFixture> | null = null;

export function saFixture(): Promise<SaFixture> {
  if (!fixture) {
    fixture = (async () => {
      const kp = (await webcrypto.subtle.generateKey(
        { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
        true,
        ['sign', 'verify'],
      )) as webcrypto.CryptoKeyPair;
      const pkcs8 = new Uint8Array(await webcrypto.subtle.exportKey('pkcs8', kp.privateKey));
      const pem = (): string => {
        const b64 = base64Encode(pkcs8);
        const lines: string[] = [];
        for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
        return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
      };
      return {
        publicKey: kp.publicKey,
        pkcs8,
        pem,
        saJson(tokenUri = 'https://oauth2.googleapis.com/token'): string {
          return JSON.stringify({
            type: 'service_account',
            project_id: 'demo-project',
            private_key_id: 'kid123',
            private_key: pem(),
            client_email: 'bot@demo-project.iam.gserviceaccount.com',
            token_uri: tokenUri,
          });
        },
      };
    })();
  }
  return fixture;
}
