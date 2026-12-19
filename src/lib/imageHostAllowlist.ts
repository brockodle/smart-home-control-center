/** Shared allowlist for image-proxy fetch and mediaUrl rewrite (client + server). */

export const IMAGE_HOST_SUFFIXES = [
  'image.tmdb.org',
  'thetvdb.com',
  'images.igdb.com',
  'media-amazon.com',
  'ssl-images-amazon.com',
  'openlibrary.org',
  'ytimg.com',
  'yt3.ggpht.com',
] as const;

export function isAllowedImageHost(hostname: string): boolean {
  const host = hostname.replace(/^www\./, '').toLowerCase();
  return IMAGE_HOST_SUFFIXES.some((h) => host === h || host.endsWith(`.${h}`));
}
