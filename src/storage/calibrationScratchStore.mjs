export const CALIBRATION_SCRATCH_DB_NAME = 'buskero-calibration-scratch';
export const CALIBRATION_SCRATCH_DB_VERSION = 1;
export const CALIBRATION_SCRATCH_STORE_NAME = 'recordings';

function toFloat32Array(input) {
  if (input instanceof Float32Array) return new Float32Array(input);
  if (input instanceof ArrayBuffer) return new Float32Array(input.slice(0));
  if (ArrayBuffer.isView(input)) return new Float32Array(input);
  throw new TypeError('Expected Float32Array or ArrayBuffer for calibration audio samples.');
}

function createMemoryScratchAdapter() {
  const records = new Map();

  return {
    async put(record) {
      records.set(record.stepId, {
        ...record,
        samples: new Float32Array(record.samples),
      });
    },
    async get(stepId) {
      const found = records.get(stepId);
      if (!found) return null;
      return {
        ...found,
        samples: new Float32Array(found.samples),
      };
    },
    async getAll() {
      return Array.from(records.values(), (item) => ({
        ...item,
        samples: new Float32Array(item.samples),
      }));
    },
    async delete(stepId) {
      const existing = records.get(stepId);
      if (existing?.samples instanceof Float32Array) {
        existing.samples.fill(0);
      }
      records.delete(stepId);
    },
    async clear() {
      for (const item of records.values()) {
        if (item?.samples instanceof Float32Array) {
          item.samples.fill(0);
        }
      }
      records.clear();
    },
  };
}

function createIndexedDbScratchAdapter(indexedDBRef) {
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDBRef.open(CALIBRATION_SCRATCH_DB_NAME, CALIBRATION_SCRATCH_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CALIBRATION_SCRATCH_STORE_NAME)) {
          db.createObjectStore(CALIBRATION_SCRATCH_STORE_NAME, { keyPath: 'stepId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Failed to open calibration scratch store.'));
      };
    });
    return dbPromise;
  }

  async function runTx(mode, handler) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CALIBRATION_SCRATCH_STORE_NAME, mode);
      const store = tx.objectStore(CALIBRATION_SCRATCH_STORE_NAME);
      const req = handler(store);
      let result;
      if (req) {
        req.onsuccess = () => {
          result = req.result;
        };
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error('Calibration scratch IndexedDB transaction failed.'));
      tx.onabort = () => reject(tx.error || new Error('Calibration scratch IndexedDB transaction aborted.'));
    });
  }

  return {
    put: (record) => runTx('readwrite', (store) => store.put(record)),
    get: async (stepId) => (await runTx('readonly', (store) => store.get(stepId))) ?? null,
    getAll: async () => (await runTx('readonly', (store) => store.getAll())) ?? [],
    delete: (stepId) => runTx('readwrite', (store) => store.delete(stepId)),
    clear: () => runTx('readwrite', (store) => store.clear()),
  };
}

/**
 * Ephemeral local storage for guided-calibration raw audio snippets.
 * Buffers remain strictly local during a calibration session and are purged
 * immediately once calibration coefficients are extracted.
 */
export function createCalibrationScratchStore({ indexedDBRef } = {}) {
  const idb = indexedDBRef ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB : null);
  const adapter =
    idb && typeof idb.open === 'function' ? createIndexedDbScratchAdapter(idb) : createMemoryScratchAdapter();

  async function putRecording({ stepId, presetKey = 'default', expectedMidi = null, sampleRate = 48000, samples }) {
    if (!stepId) throw new TypeError('stepId is required for calibration scratch recording.');
    const floatSamples = toFloat32Array(samples);
    const record = {
      stepId: String(stepId),
      presetKey: String(presetKey || 'default'),
      expectedMidi: Number.isFinite(Number(expectedMidi)) ? Math.round(Number(expectedMidi)) : null,
      sampleRate: Math.max(8000, Math.round(Number(sampleRate) || 48000)),
      samples: floatSamples,
      byteLength: floatSamples.byteLength,
      recordedAt: Date.now(),
    };
    await adapter.put(record);
    return {
      stepId: record.stepId,
      byteLength: record.byteLength,
      sampleRate: record.sampleRate,
    };
  }

  async function getRecording(stepId) {
    if (!stepId) return null;
    const item = await adapter.get(String(stepId));
    if (!item) return null;
    return {
      ...item,
      samples: toFloat32Array(item.samples),
    };
  }

  async function getAllRecordings() {
    const all = await adapter.getAll();
    return all.map((item) => ({
      ...item,
      samples: toFloat32Array(item.samples),
    }));
  }

  async function deleteRecording(stepId) {
    if (!stepId) return;
    await adapter.delete(String(stepId));
  }

  async function purgeAllRecordings() {
    await adapter.clear();
  }

  async function getScratchSummary() {
    const all = await adapter.getAll();
    let totalBytes = 0;
    for (const item of all) {
      totalBytes += item.byteLength ?? item.samples?.byteLength ?? 0;
    }
    return { count: all.length, totalBytes };
  }

  return {
    putRecording,
    getRecording,
    getAllRecordings,
    deleteRecording,
    purgeAllRecordings,
    getScratchSummary,
  };
}
