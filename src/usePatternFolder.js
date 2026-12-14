import { useCallback, useEffect, useRef, useState } from 'react';
import { isPatternFile, patternFileExtension } from './project.mjs';

const fileOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const databaseName = 'ts404-patterns';
const storeName = 'folders';
const lastFolderKey = 'last';
let pendingWrites = Promise.resolve();

function formatPatternFolder(folderName, patterns) {
  const basenames = new Map();
  const namedPatterns = patterns.map((pattern) => ({
    ...pattern,
    basename: pattern.file.name.replace(patternFileExtension, '') || pattern.file.name,
  }));
  for (const { basename } of namedPatterns) {
    const key = basename.toLowerCase();
    basenames.set(key, (basenames.get(key) ?? 0) + 1);
  }

  const entries = namedPatterns.map(({ relativePath, file, basename }) => {
    const filename = file.name;
    const label = basenames.get(basename.toLowerCase()) > 1 ? relativePath : basename;
    return { id: relativePath, label, filename, relativePath, file };
  });
  entries.sort((left, right) => fileOrder.compare(left.filename, right.filename)
    || fileOrder.compare(left.relativePath, right.relativePath)
    || left.relativePath.localeCompare(right.relativePath));

  return { folderName, entries };
}

export function readPatternFolder(files) {
  const roots = new Set();
  const patterns = [];

  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    const separator = path.indexOf('/');
    if (separator > 0) roots.add(path.slice(0, separator));
    if (isPatternFile(file.name)) patterns.push({ path, file });
  }

  const folderName = roots.size === 1 ? roots.values().next().value : '';
  return formatPatternFolder(folderName, patterns.map(({ path, file }) => ({
    file,
    relativePath: folderName && path.startsWith(`${folderName}/`) ? path.slice(folderName.length + 1) : path,
  })));
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(databaseName, 1);
    let blocked = false;

    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Pattern folder storage is blocked.'));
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
      transaction.onabort = () => {
        const requestError = request.readyState === 'done' ? request.error : null;
        reject(transaction.error ?? requestError ?? new Error('Pattern folder storage was interrupted.'));
      };
    });
  } finally {
    database.close();
  }
}

export function savePatternFolder(folder) {
  // Keep replacement snapshots in picker order, even when a hook remounts.
  const write = pendingWrites.then(async () => {
    const files = folder.entries.map(({ filename, relativePath, file }) => ({
      filename,
      relativePath,
      lastModified: file.lastModified,
      type: file.type,
      data: file.slice(0, file.size, file.type),
    }));
    const save = (entries) => transact('readwrite', (store) => store.put({
      folderName: folder.folderName,
      files: entries,
    }, lastFolderKey));

    try {
      await save(files);
    } catch (error) {
      // Some WebKit storage modes reject Blobs while accepting ArrayBuffers.
      if (error?.name !== 'DataCloneError' && error?.name !== 'UnknownError') throw error;
      const buffers = await Promise.all(files.map(async (file) => ({ ...file, data: await file.data.arrayBuffer() })));
      await save(buffers);
    }
  });
  pendingWrites = write.catch(() => {});
  return write;
}

export async function restorePatternFolder() {
  await pendingWrites;
  const snapshot = await transact('readonly', (store) => store.get(lastFolderKey));
  if (typeof snapshot?.folderName !== 'string' || !Array.isArray(snapshot.files)) return null;

  const paths = new Set();
  const patterns = [];
  for (const entry of snapshot.files) {
    const { filename, relativePath, lastModified, type, data } = entry ?? {};
    if (typeof filename !== 'string' || !isPatternFile(filename)
      || typeof relativePath !== 'string' || relativePath.split('/').at(-1) !== filename || paths.has(relativePath)
      || !(data instanceof Blob || data instanceof ArrayBuffer)) continue;

    const file = new File([data], filename, {
      lastModified: Number.isFinite(lastModified) ? lastModified : 0,
      type: typeof type === 'string' ? type : '',
    });
    paths.add(relativePath);
    patterns.push({ relativePath, file });
  }
  return formatPatternFolder(snapshot.folderName, patterns);
}

export function usePatternFolder({ onError } = {}) {
  const inputRef = useRef(null);
  const mounted = useRef(false);
  const selection = useRef(0);
  const reportError = useRef(onError);
  const [folder, setFolder] = useState({ folderName: '', entries: [] });

  useEffect(() => {
    reportError.current = onError;
  }, [onError]);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    restorePatternFolder().then((remembered) => {
      if (active && selection.current === 0 && remembered) setFolder(remembered);
    }, () => {});

    return () => {
      active = false;
      mounted.current = false;
    };
  }, []);

  const openFolder = useCallback(() => inputRef.current?.click(), []);
  const onChange = useCallback((event) => {
    const input = event.currentTarget;
    if (!input.files?.length) return;

    const next = readPatternFolder(input.files);
    const version = ++selection.current;
    setFolder(next);
    savePatternFolder(next).catch(() => {
      if (mounted.current && selection.current === version) {
        reportError.current?.('Could not save the pattern folder for future visits.');
      }
    });
    input.value = '';
  }, []);

  return {
    ...folder,
    openFolder,
    directoryInputProps: {
      ref: inputRef,
      type: 'file',
      webkitdirectory: '',
      multiple: true,
      hidden: true,
      onChange,
    },
  };
}
