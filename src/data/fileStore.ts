// Document files (PDF, Word) in the browser's IndexedDB, kept apart from the records in
// localStorage because files are far larger than localStorage allows.
// Prototype storage only: not shared, not backed up by itself, erased if site data is cleared.

const DB_NAME = 'el-relationship-workspace-files';
const STORE = 'files';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch {
      return reject(new Error('This browser is blocking file storage, so documents can’t be saved. Try a normal (non-private) window.'));
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error('This browser is blocking file storage, so documents can’t be saved. Try a normal (non-private) window.'));
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(new Error(tx.error?.name === 'QuotaExceededError' ? 'Browser storage is full. The document wasn’t saved.' : 'The document file couldn’t be saved or read.'));
      tx.onabort = tx.onerror;
    });
  } finally {
    db.close();
  }
}

export const fileStore = {
  put: (id: string, file: Blob) => run('readwrite', (s) => s.put(file, id)).then(() => undefined),
  get: async (id: string): Promise<Blob | null> => ((await run('readonly', (s) => s.get(id))) as Blob | undefined) ?? null,
  remove: (id: string) => run('readwrite', (s) => s.delete(id)).then(() => undefined),
  keys: async (): Promise<string[]> => ((await run('readonly', (s) => s.getAllKeys())) as IDBValidKey[]).map(String),
};

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}
