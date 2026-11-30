// A software passkey: it makes the responses a phone's passkey would, with a
// P-256 key from Web Crypto, so tests can add a passkey and sign in with it.
// `verified: false` makes one that does not check the user (no face, finger
// or screen lock).

const enc = new TextEncoder();

export const b64url = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromB64url = (text: string): Uint8Array =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

type Bytes = Uint8Array<ArrayBuffer>;

const concat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor> | { [key: string]: Cbor };

const head = (major: number, length: number): Bytes => {
  if (length < 24) return Uint8Array.of((major << 5) | length);
  if (length < 256) return Uint8Array.of((major << 5) | 24, length);
  return Uint8Array.of((major << 5) | 25, length >> 8, length & 255);
};

/** Just enough CBOR for an attestation object and a COSE key. */
export function cbor(value: Cbor): Bytes {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const bytes = enc.encode(value);
    return concat(head(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  const entries = value instanceof Map ? [...value] : Object.entries(value);
  return concat(head(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)]));
}

const sha256 = async (bytes: Bytes): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

/** Web Crypto's raw r||s signature as the DER that WebAuthn uses. */
const der = (raw: Uint8Array): Bytes => {
  const int = (bytes: Uint8Array): Bytes => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
    let trimmed: Bytes = new Uint8Array(bytes.slice(start));
    if ((trimmed[0] ?? 0) & 0x80) trimmed = concat(Uint8Array.of(0), trimmed);
    return concat(Uint8Array.of(0x02, trimmed.length), trimmed);
  };
  const body = concat(int(raw.slice(0, 32)), int(raw.slice(32)));
  return concat(Uint8Array.of(0x30, body.length), body);
};

export interface SoftPasskey {
  id: string;
  /** The response to registration options, as `navigator.credentials.create()` gives it. */
  register(options: { challenge: string; rp: { id?: string } }, origin: string): Promise<unknown>;
  /** The response to authentication options. */
  signIn(
    options: { challenge: string; rpId?: string },
    origin: string,
    check?: { verified?: boolean },
  ): Promise<unknown>;
}

export async function softPasskey(
  rpId: string,
  { verified = true, userHandle }: { verified?: boolean; userHandle?: string } = {},
): Promise<SoftPasskey> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]));
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey));
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const id = b64url(credentialId);
  let counter = 0;
  const rpHash = await sha256(enc.encode(rpId));
  // user present, user verified, backup eligible, backed up
  const flags = 0x01 | (verified ? 0x04 : 0) | 0x08 | 0x10;

  const client = (type: string, challenge: string, origin: string) =>
    enc.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

  return {
    id,
    register(options, origin) {
      const cose = new Map<Cbor, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, fromB64url(jwk.x ?? '')],
        [-3, fromB64url(jwk.y ?? '')],
      ]);
      const authData = concat(
        rpHash,
        Uint8Array.of(flags | 0x40),
        Uint8Array.of(0, 0, 0, counter),
        new Uint8Array(16),
        Uint8Array.of(0, credentialId.length),
        credentialId,
        cbor(cose),
      );
      const attestationObject = cbor({ fmt: 'none', attStmt: {}, authData });
      return Promise.resolve({
        id,
        rawId: id,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(client('webauthn.create', options.challenge, origin)),
          attestationObject: b64url(attestationObject),
          transports: ['internal', 'hybrid'],
        },
      });
    },
    async signIn(options, origin, check = {}) {
      counter += 1;
      const signFlags = check.verified === false ? flags & ~0x04 : flags;
      const authData = concat(rpHash, Uint8Array.of(signFlags), Uint8Array.of(0, 0, 0, counter));
      const clientData = client('webauthn.get', options.challenge, origin);
      const signed = concat(authData, await sha256(clientData));
      const raw = new Uint8Array(
        await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, signed),
      );
      return {
        id,
        rawId: id,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(clientData),
          authenticatorData: b64url(authData),
          signature: b64url(der(raw)),
          ...(userHandle === undefined ? {} : { userHandle }),
        },
      };
    },
  };
}
