import forge from 'node-forge';
import { config } from '../config.js';

type DecoResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string; detail?: unknown };

async function decoFetch(path: string, init: RequestInit = {}) {
  return fetch(`${config.deco.url}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      ...(init.headers || {}),
    },
  });
}

async function login(): Promise<DecoResult<{ stok: string }>> {
  if (!config.deco.password) return { ok: false, error: 'deco_not_configured' };

  try {
    const keyRes = await decoFetch('/cgi-bin/luci/;stok=/login?form=keys', {
      method: 'POST',
      body: JSON.stringify({ operation: 'read' }),
    });
    const keyText = await keyRes.text();
    if (!keyText.trim()) {
      return { ok: false, error: 'deco_key_empty', detail: { status: keyRes.status } };
    }
    const keyData = JSON.parse(keyText) as {
      error_code?: number;
      result?: { password?: string[] };
    };
    const modulus = keyData.result?.password?.[0];
    const exponent = keyData.result?.password?.[1] || '010001';
    if (!modulus) {
      return { ok: false, error: 'deco_key_failed', detail: keyData };
    }

    let encrypted: string;
    try {
      const n = new forge.jsbn.BigInteger(modulus, 16);
      const e = new forge.jsbn.BigInteger(exponent, 16);
      const publicKey = forge.pki.rsa.setPublicKey(n, e);
      encrypted = forge.util.encode64(publicKey.encrypt(config.deco.password, 'RSAES-PKCS1-V1_5'));
    } catch (err) {
      return {
        ok: false,
        error: 'deco_encrypt_failed',
        detail: err instanceof Error ? err.message : String(err),
      };
    }

    const loginRes = await decoFetch('/cgi-bin/luci/;stok=/login?form=login', {
      method: 'POST',
      body: JSON.stringify({
        operation: 'login',
        params: { username: config.deco.username, password: encrypted },
      }),
    });
    const loginText = await loginRes.text();
    if (!loginText.trim()) {
      return {
        ok: false,
        error: loginRes.status === 403 ? 'deco_login_forbidden' : 'deco_login_empty',
        detail: { status: loginRes.status },
      };
    }
    const loginData = JSON.parse(loginText) as {
      error_code?: number;
      result?: { stok?: string };
    };
    if (!loginRes.ok || !loginData.result?.stok) {
      return { ok: false, error: 'deco_login_failed', detail: loginData };
    }
    return { ok: true, data: { stok: loginData.result.stok } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function rebootDeco(): Promise<DecoResult<{ message: string }>> {
  const auth = await login();
  if (!auth.ok) return auth;
  try {
    // Try common reboot endpoints across Deco firmwares
    const attempts = [
      {
        path: `/cgi-bin/luci/;stok=${auth.data.stok}/admin/system?form=reboot`,
        body: { operation: 'write', params: { reboot_type: '2' } },
      },
      {
        path: `/cgi-bin/luci/;stok=${auth.data.stok}/admin/device?form=reboot`,
        body: { operation: 'reboot', params: {} },
      },
      {
        path: `/cgi-bin/luci/;stok=${auth.data.stok}/admin/system?form=reboot`,
        body: { operation: 'reboot' },
      },
    ];

    let lastDetail: unknown;
    for (const attempt of attempts) {
      const res = await decoFetch(attempt.path, {
        method: 'POST',
        body: JSON.stringify(attempt.body),
      });
      const data = await res.json().catch(() => ({}));
      lastDetail = data;
      const code = (data as { error_code?: number }).error_code;
      if (res.ok && (code === undefined || code === 0)) {
        return { ok: true, data: { message: 'Reboot requested for Deco network' } };
      }
    }
    return { ok: false, error: 'deco_reboot_failed', detail: lastDetail };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function decoStatus() {
  if (!config.deco.password) {
    return { ok: false, configured: false, error: 'Set DECO_PASSWORD in .env' };
  }
  try {
    const res = await decoFetch('/');
    // Soft-check credentials without rebooting
    const auth = await login();
    return {
      ok: res.ok,
      configured: true,
      authenticated: auth.ok,
      authError: auth.ok ? undefined : auth.error,
    };
  } catch (err) {
    return { ok: false, configured: true, error: err instanceof Error ? err.message : String(err) };
  }
}
