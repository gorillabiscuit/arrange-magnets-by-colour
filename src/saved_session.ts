/**
 * Keeps the session in the browser's own database (IndexedDB) on this Mac, so a page reload
 * does not lose the scan, the names or the progress. Two records are kept apart because the
 * pictures are large and change rarely, while the rest is small and changes often.
 */

const DATABASE_NAME = "magnet-gradient";
const STORE_NAME = "session";

export type SavedRecordName = "state" | "pictures";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("The browser's storage could not be opened, so the session cannot be saved.", { cause: request.error }));
  });
}

async function runOnStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const request = action(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(new Error("Saving or loading the session failed.", { cause: transaction.error }));
      transaction.onabort = () => reject(new Error("Saving or loading the session failed.", { cause: transaction.error }));
    });
  } finally {
    database.close();
  }
}

export async function saveRecord(name: SavedRecordName, value: unknown): Promise<void> {
  await runOnStore("readwrite", (store) => store.put(value, name));
}

export function loadRecord<T>(name: SavedRecordName): Promise<T | undefined> {
  return runOnStore<T | undefined>("readonly", (store) => store.get(name));
}

export async function clearSavedSession(): Promise<void> {
  await runOnStore("readwrite", (store) => store.clear());
}
