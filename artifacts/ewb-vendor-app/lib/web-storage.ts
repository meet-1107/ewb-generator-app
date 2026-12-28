/**
 * AsyncStorage for the web app, on IndexedDB (metro.config.js uses this file in its place on the web): the browser's
 * localStorage holds about 5 MB for the whole website, too little for an account with product photos.
 */
const DATABASE = 'ewayeasy-app';
const TABLE = 'items';

let opening: Promise<IDBDatabase> | null = null;
const open = () => (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
  request.onsuccess = () => {
    const database = request.result;
    // The website empties it on sign-out: let go of it, and open it again when needed.
    database.onversionchange = () => {
      database.close();
      opening = null;
    };
    resolve(database);
  };
  request.onerror = () => {
    opening = null;
    reject(request.error ?? new Error('The browser did not open its storage.'));
  };
}));

/** One transaction: every write in it is saved, or none. */
async function run<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const database = await open();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(TABLE, mode);
    const request = work(transaction.objectStore(TABLE));
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error ?? new Error('The browser could not save.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('The browser is out of storage.'));
  });
}

const storage = {
  /** What the website itself saved (the terms accepted there) is in localStorage, under the same names. */
  async getItem(key: string): Promise<string | null> {
    const value = await run<string | undefined>('readonly', (table) => table.get(key) as IDBRequest<string | undefined>);
    return value ?? localStorage.getItem(key);
  },
  async setItem(key: string, value: string) {
    await run('readwrite', (table) => void table.put(value, key));
  },
  async removeItem(key: string) {
    await run('readwrite', (table) => void table.delete(key));
  },
  async multiSet(pairs: [string, string][]) {
    await run('readwrite', (table) => pairs.forEach(([key, value]) => table.put(value, key)));
  },
  async multiRemove(keys: string[]) {
    await run('readwrite', (table) => keys.forEach((key) => table.delete(key)));
  },
  async getAllKeys(): Promise<string[]> {
    return ((await run('readonly', (table) => table.getAllKeys())) ?? []).map(String);
  },
};

export default storage;
