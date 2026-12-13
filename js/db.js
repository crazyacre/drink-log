// Tiny IndexedDB wrapper for the drink log.
const DB_NAME = 'drink-log';
const DB_VERSION = 1;
const STORE = 'drinks';

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('timestamp', 'timestamp');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // iOS can drop the connection when the app is backgrounded; reopen next time.
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('IndexedDB open blocked');
  });
  return dbPromise;
}

function run(mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

// Retry once on a fresh connection if the old one went stale.
async function withRetry(mode, fn) {
  try {
    return await run(mode, fn);
  } catch (err) {
    dbPromise = null;
    return run(mode, fn);
  }
}

export const getAll = () => withRetry('readonly', (s) => s.getAll());
export const put = (drink) => withRetry('readwrite', (s) => { s.put(drink); });
export const remove = (id) => withRetry('readwrite', (s) => { s.delete(id); });
export const clear = () => withRetry('readwrite', (s) => { s.clear(); });
export const replaceAll = (drinks) => withRetry('readwrite', (s) => {
  s.clear();
  for (const d of drinks) s.put(d);
});
