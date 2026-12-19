import { proxyMediaUrl } from './mediaUrl';

/** Decode URLs into the browser cache before revealing UI (avoids layout pop). */
export function preloadImages(
  urls: Array<string | null | undefined>,
  timeoutMs = 2500
): Promise<void> {
  const unique = [...new Set(urls.filter((u): u is string => Boolean(u)))];
  if (!unique.length) return Promise.resolve();

  return Promise.all(
    unique.map(
      (url) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            resolve();
          };
          const timer = window.setTimeout(finish, timeoutMs);
          img.onload = () => {
            if (typeof img.decode === 'function') {
              img.decode().then(finish, finish);
            } else {
              finish();
            }
          };
          img.onerror = finish;
          img.src = proxyMediaUrl(url) || url;
        })
    )
  ).then(() => undefined);
}
