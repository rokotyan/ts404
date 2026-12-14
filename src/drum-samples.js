const databaseName = 'ts404-drum-samples';
const storeName = 'samples';
const sampleRate = 44_100;
const peakCount = 768;
const memoryOnly = new Map();

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'id' });
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Drum sample storage is blocked.'));
    };
  });
}

async function transact(mode, operation) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error('Drum sample storage was interrupted.'));
    });
  } finally {
    database.close();
  }
}

async function sampleId(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function waveform(channels, rate) {
  const frameCount = channels[0].length;
  const buckets = Math.min(peakCount, frameCount);
  const peaks = new Float32Array(buckets * 2);
  for (let bucket = 0; bucket < buckets; bucket++) {
    const start = Math.floor(bucket * frameCount / buckets);
    const end = Math.floor((bucket + 1) * frameCount / buckets);
    let min = Infinity;
    let max = -Infinity;
    for (const channel of channels) {
      for (let frame = start; frame < end; frame++) {
        min = Math.min(min, channel[frame]);
        max = Math.max(max, channel[frame]);
      }
    }
    peaks[bucket * 2] = min;
    peaks[bucket * 2 + 1] = max;
  }
  return { duration: frameCount / rate, peaks };
}

async function decode(record) {
  let buffer;
  try {
    const decoder = new OfflineAudioContext(2, 1, sampleRate);
    buffer = await decoder.decodeAudioData(record.bytes.slice(0));
  } catch {
    throw new Error(`Could not decode “${record.name}”. Choose an audio file your browser can play.`);
  }
  if (buffer.numberOfChannels > 2) throw new Error(`“${record.name}” has more than two channels. Choose a mono or stereo sample.`);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  return { ...record, sampleRate: buffer.sampleRate, channels, wave: waveform(channels, buffer.sampleRate) };
}

async function register(record) {
  const asset = await decode(record);
  try {
    await transact('readwrite', (store) => store.put(record));
    memoryOnly.delete(record.id);
    return asset;
  } catch {
    memoryOnly.set(record.id, record);
    return { ...asset, memoryOnly: true };
  }
}

export async function importDrumSample(file) {
  const bytes = await file.arrayBuffer();
  return register({ id: await sampleId(bytes), name: file.name, type: file.type, bytes });
}

async function readRecord(id) {
  const record = memoryOnly.get(id) ?? await transact('readonly', (store) => store.get(id));
  if (!record) throw new Error('A drum sample is missing. Reload its audio file on the affected track.');
  return record;
}

export async function restoreDrumSample(id) {
  return decode(await readRecord(id));
}

export function drumSampleIds(tracks = []) {
  return [...new Set(tracks.map(({ sampleId: id }) => id).filter(Boolean))];
}

function encodeBytes(bytes) {
  const view = new Uint8Array(bytes);
  const chunks = [];
  const chunkSize = 24_576;
  // Encode complete base64 groups so padding occurs only at the end.
  for (let index = 0; index < view.length; index += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...view.subarray(index, index + chunkSize))));
  }
  return chunks.join('');
}

export async function packDrumSamples(tracks, assets) {
  return Promise.all(drumSampleIds(tracks).map(async (id) => {
    const { name, type, bytes } = Object.hasOwn(assets, id) ? assets[id] : await readRecord(id);
    return { id, name, type, data: encodeBytes(bytes) };
  }));
}

export async function unpackDrumSamples(entries = [], tracks) {
  const referenced = new Set(drumSampleIds(tracks));
  return Promise.all(entries.filter(({ id }) => referenced.has(id)).map(async ({ id, name, type, data }) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0)).buffer;
    if (await sampleId(bytes) !== id) throw new Error(`Drum sample “${name}” does not match its saved audio data.`);
    return register({ id, name, type, bytes });
  }));
}
