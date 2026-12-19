type UpNextListener = (revision: number) => void;

let revision = Date.now();
const listeners = new Set<UpNextListener>();

export function getUpNextRevision(): number {
  return revision;
}

/** Bump revision and notify live SSE subscribers (cross-user sync). */
export function notifyUpNextChanged(): number {
  revision = Date.now();
  for (const listener of listeners) {
    try {
      listener(revision);
    } catch {
      // Ignore broken subscribers; they will drop on close.
    }
  }
  return revision;
}

export function subscribeUpNext(listener: UpNextListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper */
export function __resetUpNextSyncForTests() {
  revision = Date.now();
  listeners.clear();
}
