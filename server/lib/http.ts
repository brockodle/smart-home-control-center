export async function probe(url: string, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    return { ok: res.ok || (res.status >= 200 && res.status < 500), status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

export async function upstreamJson(url: string, init: RequestInit = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = new Headers(init.headers || {});
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');
    const res = await fetch(url, { ...init, headers, signal: controller.signal });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return { ok: res.ok, status: res.status, data: await res.json() };
    }
    const text = await res.text();
    if (text.trimStart().startsWith('<!') || text.trimStart().startsWith('<html')) {
      return {
        ok: false,
        status: res.status || 502,
        error: 'Upstream returned HTML instead of JSON — check API base URL / Accept headers',
        text: text.slice(0, 200),
      };
    }
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}
