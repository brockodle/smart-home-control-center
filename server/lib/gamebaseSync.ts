type GamebaseListener = (revision: number) => void;

let revision = Date.now();
const listeners = new Set<GamebaseListener>();

export function getGamebaseRevision(): number {
  return revision;
}

/** Bump revision and notify live SSE subscribers. */
export function notifyGamebaseChanged(): number {
  revision = Date.now();
  for (const listener of listeners) {
    try {
      listener(revision);
    } catch {
      /* ignore broken subscribers */
    }
  }
  return revision;
}

export function subscribeGamebase(listener: GamebaseListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper */
export function __resetGamebaseSyncForTests() {
  revision = Date.now();
  listeners.clear();
}
