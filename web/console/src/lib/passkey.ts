interface PasskeyItem { id: string; name: string; created_at: string }
interface PasskeyModule {
  passkeyRequest(base: string, action: string, fields?: { id: string }): Promise<{ items: PasskeyItem[]; relogin?: boolean }>;
  usePasskey(base: string, registering: boolean, name?: string): Promise<void>;
}

export async function passkeyModule(base: string): Promise<PasskeyModule> {
  return import(base + '/static/shared/passkeys.js');
}

export function passkeysAvailable() {
  return window.isSecureContext && typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials;
}

export function keyError(error: unknown) {
  if (error instanceof DOMException && ['NotAllowedError', 'AbortError', 'InvalidStateError'].includes(error.name)) return '安全密钥操作已取消或密钥不可用';
  return (error as Error).message;
}
