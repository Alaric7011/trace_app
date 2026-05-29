/**
 * db.js — Vanilla IndexedDB storage layer
 * Stores: projects (metadata), images (blobs), appState (key-value)
 */
const DB = (() => {
  const DB_NAME    = 'AnimeTraceDB';
  const DB_VERSION = 1;
  let _db = null;

  // ── Init ─────────────────────────────────────────────────────────────────
  async function init() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('images')) {
          // key: "<projectId>-orig" or "<projectId>-proc"
          db.createObjectStore('images', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('appState')) {
          db.createObjectStore('appState', { keyPath: 'key' });
        }
      };

      req.onsuccess = (e) => {
        _db = e.target.result;
        resolve();
      };

      req.onerror = (e) => reject(e.target.error);
      req.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  function tx(storeName, mode = 'readonly') {
    return _db.transaction(storeName, mode).objectStore(storeName);
  }

  function wrap(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror  = (e) => reject(e.target.error);
    });
  }

  // ── CRUD ──────────────────────────────────────────────────────────────────
  async function put(storeName, data) {
    return wrap(tx(storeName, 'readwrite').put(data));
  }

  async function get(storeName, id) {
    return wrap(tx(storeName).get(id));
  }

  async function getAll(storeName) {
    return wrap(tx(storeName).getAll());
  }

  async function remove(storeName, id) {
    return wrap(tx(storeName, 'readwrite').delete(id));
  }

  // ── App-state helpers ─────────────────────────────────────────────────────
  async function setState(key, value) {
    return put('appState', { key, value });
  }

  async function getState(key) {
    const row = await get('appState', key);
    return row ? row.value : undefined;
  }

  // ── Image blob helpers ────────────────────────────────────────────────────
  async function saveImageBlob(projectId, role, blob) {
    // role: 'orig' | 'proc'
    return put('images', { id: `${projectId}-${role}`, blob });
  }

  async function loadImageBlob(projectId, role) {
    const row = await get('images', `${projectId}-${role}`);
    return row ? row.blob : null;
  }

  async function deleteProjectImages(projectId) {
    await remove('images', `${projectId}-orig`);
    await remove('images', `${projectId}-proc`);
  }

  return {
    init,
    put, get, getAll, remove,
    setState, getState,
    saveImageBlob, loadImageBlob, deleteProjectImages
  };
})();
