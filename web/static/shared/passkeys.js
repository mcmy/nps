export function passkeysAvailable() {
  return window.isSecureContext && typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials;
}

export async function passkeyRequest(base, action, fields = {}) {
  const response = await fetch(base + '/api/v1/auth/passkeys/' + action, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(fields),
  });
  const result = response.headers.get('content-type')?.includes('json') ? await response.json() : null;
  if (!response.ok || result?.status !== 1) {
    throw new Error(result?.msg || response.statusText || 'Passkey operation failed');
  }
  return result;
}

function decode(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

function encode(value) {
  return btoa(Array.from(new Uint8Array(value), byte => String.fromCharCode(byte)).join(''))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function usePasskey(base, registering, name = '') {
  if (!passkeysAvailable()) throw new Error('Passkeys require HTTPS or localhost and a compatible browser');
  const operation = registering ? 'register' : 'login';
  const { options } = await passkeyRequest(base, operation + '/begin');
  const publicKey = options.publicKey;
  publicKey.challenge = decode(publicKey.challenge);
  if (publicKey.user) publicKey.user.id = decode(publicKey.user.id);
  for (const field of ['allowCredentials', 'excludeCredentials']) {
    for (const item of publicKey[field] || []) item.id = decode(item.id);
  }
  const key = await (registering ? navigator.credentials.create({ publicKey }) : navigator.credentials.get({ publicKey }));
  if (!key) throw new Error('Passkey operation cancelled');
  const result = key.response;
  const response = { clientDataJSON: encode(result.clientDataJSON) };
  if (registering) {
    response.attestationObject = encode(result.attestationObject);
    if (result.getTransports) response.transports = result.getTransports();
  } else {
    response.authenticatorData = encode(result.authenticatorData);
    response.signature = encode(result.signature);
    response.userHandle = result.userHandle ? encode(result.userHandle) : null;
  }
  await passkeyRequest(base, operation + '/finish', {
    name,
    credential: {
      id: key.id,
      rawId: encode(key.rawId),
      type: key.type,
      authenticatorAttachment: key.authenticatorAttachment,
      clientExtensionResults: key.getClientExtensionResults(),
      response,
    },
  });
}
