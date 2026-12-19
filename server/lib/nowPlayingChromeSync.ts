import fs from 'node:fs';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';

const PATH = `${DATA_DIR}/now-playing-chrome-revision.json`;

type Store = { revision: number };

function read(): Store {
  try {
    if (!fs.existsSync(PATH)) return { revision: 0 };
    const raw = JSON.parse(fs.readFileSync(PATH, 'utf8')) as Partial<Store>;
    return { revision: Number(raw.revision) || 0 };
  } catch {
    return { revision: 0 };
  }
}

function write(store: Store) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(PATH, JSON.stringify(store, null, 2));
}

/** Bump when preferred-entity or Correct/Identify overrides change. */
export function bumpNpChromeRevision(): number {
  const store = read();
  store.revision = (store.revision || 0) + 1;
  write(store);
  return store.revision;
}

export function getNpChromeRevision(): number {
  return read().revision || 0;
}
