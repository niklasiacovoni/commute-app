// What the app keeps on the phone. Small values (keys, choices) in localStorage; big lists in IndexedDB.
// Nothing here ever leaves the phone.

export const settings = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
};

const DB_NAME = 'pendla';
const STORE = 'big';
const memory = new Map();
let opening = null;

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('blocked'));
    });
  }
  return opening;
}

function run(mode, work) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const request = work(transaction.objectStore(STORE));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      }),
  );
}

// Falls back to memory when the browser refuses storage: the app still works, it just fetches again next time.
export const big = {
  async get(key) {
    try {
      const value = await run('readonly', (store) => store.get(key));
      return value === undefined ? null : value;
    } catch {
      return memory.has(key) ? memory.get(key) : null;
    }
  },
  async set(key, value) {
    memory.set(key, value);
    try {
      await run('readwrite', (store) => store.put(value, key));
      return true;
    } catch {
      return false;
    }
  },
};
