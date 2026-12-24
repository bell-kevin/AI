// The AI model runs in the visitor's browser with WebLLM, so there is no
// server and no API key. Every device tries the smarter 2B model first and
// falls back to the smaller 0.8B model if the 2B can't load.
const WEBLLM_URL = 'https://esm.run/@mlc-ai/web-llm@0.2.89';
const MODELS = {
  large: { id: 'Qwen3.5-2B-q4f16_1-MLC', label: 'Qwen3.5 2B', size: 'about 1 GB' },
  small: { id: 'Qwen3.5-0.8B-q4f16_1-MLC', label: 'Qwen3.5 0.8B', size: 'about 450 MB' },
};
// Small models copy names from the prompt, so keep it short and say plainly
// what the assistant is.
const SYSTEM_PROMPT =
  'You are AI Assistant, a helpful AI chatbot. You are an AI, not a person. ' +
  'Answer in plain English, in a few sentences unless the user asks for detail. ' +
  'Even then, keep it under about 200 words. ' +
  'Never make up facts, names, numbers or dates. When looked-up facts are given, ' +
  'answer from them. If you are not sure of something, say you are not sure instead of guessing.';
// Wikipedia, weather, alerts, air quality, earthquakes, books, history,
// dictionary, date and math lookups (see lookups.js).
// Same version as in index.html, so a phone with older cached files gets the new ones.
const ASSET_VERSION = '2026-12-25a';
const LOOKUPS_URL = new URL(`lookups.js?v=${ASSET_VERSION}`, window.location.href).href;
// Greedy decoding: temperature 0 makes the model always pick its most likely
// next word, so the same question gets the same answer. The model files
// default to temperature 1.0, which made the small model ramble. A light
// repetition penalty stops greedy decoding from getting stuck in a loop.
const SAMPLING = { temperature: 0, top_p: 1, repetition_penalty: 1.05, seed: 0 };
// Both models have a 4096-token window. Keep the conversation well under it
// (roughly 3 characters per token), leaving room for the reply.
const HISTORY_CHAR_BUDGET = 7500;
// Phones read the prompt and write far more slowly, and while the model is
// working the browser can stop responding. Keep less of the conversation and
// cap the answer there, so a reply starts sooner and ends sooner.
const ON_PHONE =
  /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '') ||
  (window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
const HISTORY_BUDGET = ON_PHONE ? 2500 : HISTORY_CHAR_BUDGET;
// Android apps that show web pages in a built-in browser view (DuckDuckGo
// and most in-app browsers) run the page's graphics work on the app's own
// screen thread, unlike Chrome, which keeps it in a separate process. There
// the 2B model kept the app busy long enough for Android to say it wasn't
// responding, so these get the smaller model, which does far less work per word.
// DuckDuckGo's Android app now sends the same user agent as Chrome, so the
// browser's brand list is checked too: a WebView or DuckDuckGo shows there.
const UA_BRANDS = ((navigator.userAgentData && navigator.userAgentData.brands) || [])
  .map((entry) => entry.brand)
  .join(' ');
const IN_APP_BROWSER =
  /Android/i.test(navigator.userAgent || '') &&
  (/; wv\)|DuckDuckGo\//i.test(navigator.userAgent || '') || /WebView|DuckDuckGo/i.test(UA_BRANDS));
// Slow mode: browsers that can't run the model on the graphics chip
// (Firefox on Android and Linux, for example) run a small model on the
// processor instead, with wllama (llama.cpp built for the browser). GitHub
// Pages can't send the headers that allow several threads, so it uses one
// core: answers take about a minute on a phone.
const WLLAMA_URL = 'https://cdn.jsdelivr.net/npm/@wllama/wllama@4.1.0/esm/index.js';
const WLLAMA_WASM = 'https://cdn.jsdelivr.net/npm/@wllama/wllama@4.1.0/esm/wasm/wllama.wasm';
const CPU_MODEL = {
  id: 'Qwen3.5-0.8B-Q4_K_M-gguf',
  label: 'Qwen3.5 0.8B',
  size: 'about 530 MB',
  url: 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/main/Qwen3.5-0.8B-Q4_K_M.gguf',
  cpu: true,
};
// Adding ?slowmode to the address tries slow mode in any browser, for testing.
const FORCE_SLOW_MODE = new URLSearchParams(window.location.search).has('slowmode');
const SLOW_MODE_NOTE = "Slow mode: this browser can't use the graphics chip";

// Whether the WebGPU models can run here: a graphics adapter with 16-bit
// shader support, which both models need.
async function canUseGpu() {
  if (!navigator.gpu) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter && adapter.features && adapter.features.has('shader-f16'));
  } catch {
    return false;
  }
}

const MODEL_ORDER = IN_APP_BROWSER ? ['small', 'large'] : ['large', 'small'];
const modelsInOrder = () => MODEL_ORDER.map((key) => MODELS[key]);
const MAX_REPLY_TOKENS = ON_PHONE ? 400 : 1024;
const NO_WEBGPU_MESSAGE =
  'This chatbot runs the AI right in your browser, and it needs a browser with WebGPU ' +
  'and a working graphics chip to do that. Please try a recent version of Chrome, Edge ' +
  'or Safari (version 26 or newer).';

function errorText(err) {
  return err ? String(err.message || err) : '';
}

function isNoGpuError(err) {
  return /compatible GPU|WebGPU is not available/i.test(errorText(err));
}

function isNetworkError(err) {
  return (
    (err && err.name === 'DownloadError') ||
    /NetworkError|network error|Failed to fetch|Load failed|ERR_/i.test(errorText(err))
  );
}

const NETWORK_RETRIES = 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The model's weight files are downloaded here rather than by WebLLM. WebLLM
// saves each file with the browser's Cache.add(), which reports nothing until a
// whole file is done and starts a file over from zero if the connection drops.
// The 2B's first file alone is 254 MB, so on a phone that meant a long silent
// wait and a download that kept failing. Here each file comes in pieces that
// can pick up where they stopped, with live progress, and is then saved where
// WebLLM looks for it, so WebLLM finds everything already downloaded.
const MODEL_CACHE_NAME = 'webllm/model';
const PARALLEL_DOWNLOADS = 4;
// Tries for one file in a row without any new bytes arriving.
const FILE_RETRIES = 8;
// Gather downloaded bytes into Blobs every 8 MB so the browser can keep them on
// disk instead of in memory.
const FLUSH_BYTES = 8 * 1024 * 1024;

class DownloadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DownloadError';
  }
}

function fileLabel(url) {
  const { hostname, pathname } = new URL(url);
  return `${pathname.split('/').pop()} from ${hostname}`;
}

// Same rule WebLLM uses to turn a model's address into its download folder.
function modelBaseUrl(webllm, model) {
  const record = webllm.prebuiltAppConfig.model_list.find((item) => item.model_id === model.id);
  let url = record.model.endsWith('/') ? record.model : `${record.model}/`;
  if (!/.+\/resolve\/.+\//.test(url)) url += 'resolve/main/';
  return new URL(url).href;
}

// Download one file, resuming with a Range request after a dropped connection.
// A connection that sends nothing for this long is treated as dropped. On a
// phone a download can hang without any error, for example after the screen
// turns off, and it would otherwise wait forever.
const STALL_MS = 30000;

async function downloadFile(url, expectedSize, onBytes, signal, onRetry = () => {}) {
  let parts = [];
  let pending = [];
  let pendingBytes = 0;
  let received = 0;
  // The most bytes this file has ever had. The failure count only resets when
  // a try gets further than that, so a server that keeps sending a wrong-size
  // file still runs out of tries.
  let furthest = 0;
  let failuresInARow = 0;

  const restart = () => {
    onBytes(-received);
    parts = [];
    pending = [];
    pendingBytes = 0;
    received = 0;
  };

  for (;;) {
    let response;
    // Each try has its own cancel switch, flipped when the whole download is
    // cancelled or when no bytes arrive for STALL_MS.
    const attempt = new AbortController();
    const cancelAttempt = () => attempt.abort();
    if (signal) signal.addEventListener('abort', cancelAttempt, { once: true });
    let stallTimer = setTimeout(cancelAttempt, STALL_MS);
    const stillMoving = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(cancelAttempt, STALL_MS);
    };
    try {
      const options = { signal: attempt.signal };
      if (received) options.headers = { Range: `bytes=${received}-` };
      response = await fetch(url, options);
      stillMoving();
      if (received && response.status === 200) {
        // The server sent the whole file instead of the rest of it.
        restart();
      } else if (!response.ok) {
        throw new DownloadError(`HTTP ${response.status} for ${fileLabel(url)}`);
      }
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        stillMoving();
        pending.push(value);
        pendingBytes += value.length;
        received += value.length;
        if (received > furthest) {
          furthest = received;
          failuresInARow = 0;
        }
        onBytes(value.length);
        if (pendingBytes >= FLUSH_BYTES) {
          parts.push(new Blob(pending));
          pending = [];
          pendingBytes = 0;
        }
      }
      parts.push(new Blob(pending));
      const blob = new Blob(parts);
      if (expectedSize && blob.size !== expectedSize) {
        restart();
        throw new DownloadError(
          `${fileLabel(url)} arrived as ${blob.size} bytes instead of ${expectedSize}`
        );
      }
      return blob;
    } catch (err) {
      // Another file failed for good, so this download was cancelled.
      if (signal && signal.aborted) throw err;
      const status = response ? response.status : 0;
      // A missing file or a refused request won't fix itself by trying again.
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) throw err;
      failuresInARow++;
      const where = `${fileLabel(url)} after ${Math.round(received / 1048576)} MB`;
      console.warn(`Download of ${url} failed (try ${failuresInARow}, HTTP ${status || 'none'})`, err);
      if (failuresInARow >= FILE_RETRIES) {
        throw err instanceof DownloadError
          ? err
          : new DownloadError(`${errorText(err) || 'connection lost'} (${where})`);
      }
      onRetry();
      await sleep(Math.min(1000 * 2 ** (failuresInARow - 1), 15000));
      if (signal && signal.aborted) throw new DownloadError('Download cancelled');
    } finally {
      clearTimeout(stallTimer);
      if (signal) signal.removeEventListener('abort', cancelAttempt);
    }
  }
}

// ---------- Downloading with the screen off ----------
//
// Phones pause a page's scripts when the screen turns off, which pauses our
// own downloader. Where the browser supports Background Fetch (Chrome on
// Android and desktop), the browser itself downloads the files, with a
// notification, and sw.js saves them. Elsewhere a screen wake lock keeps the
// screen from turning off on its own while the page downloads.

let serviceWorkerReady = null;
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !('BackgroundFetchManager' in window)) return null;
  if (!serviceWorkerReady) {
    serviceWorkerReady = navigator.serviceWorker
      .register('sw.js', { updateViaCache: 'none' })
      .then(async (registration) => {
        const worker = registration.active || registration.waiting || registration.installing;
        if (worker && worker.state !== 'activated') {
          await new Promise((resolve) => {
            worker.addEventListener('statechange', () => worker.state === 'activated' && resolve());
          });
        }
        return registration;
      })
      .catch((err) => {
        console.warn('Service worker not available', err);
        return null;
      });
  }
  return serviceWorkerReady;
}

const BACKGROUND_STALL_MS = 20000;
// After a background download stalls, this browser skips it for a week, so
// each visit doesn't wait 20 seconds for it to stall again.
const BACKGROUND_SKIP_KEY = 'ai-assistant-skip-background-download';
const BACKGROUND_SKIP_DAYS = 7;

function backgroundDownloadSkipped() {
  try {
    return Number(localStorage.getItem(BACKGROUND_SKIP_KEY) || 0) > Date.now();
  } catch {
    return false;
  }
}

// Ask the browser to download the files itself. Resolves once they're saved,
// or once the browser gives up, after which the page downloads what's left.
async function backgroundFetchModel(model, missing, savedBytes, total, onProgress, cache) {
  const registration = await registerServiceWorker();
  if (!registration || !registration.backgroundFetch) return false;
  const id = `model-${model.id}`;
  let fetchJob;
  try {
    fetchJob = await registration.backgroundFetch.get(id);
    if (!fetchJob && backgroundDownloadSkipped()) return false;
    if (!fetchJob) {
      fetchJob = await registration.backgroundFetch.fetch(
        id,
        missing.map((file) => file.url),
        {
          title: `Downloading ${model.label} for the AI assistant`,
          downloadTotal: missing.reduce((sum, file) => sum + file.size, 0),
        }
      );
    }
  } catch (err) {
    // For example, the visitor blocked downloads, or storage is short.
    console.warn('Background download not available', err);
    return false;
  }

  const allSaved = async () => {
    const keys = new Set((await cache.keys()).map((request) => request.url));
    return missing.every((file) => keys.has(file.url));
  };
  return new Promise((resolve) => {
    let finished = false;
    let doneAt = 0;
    // When the browser's download makes no progress for a while the page can
    // see it (Chrome can hold it back, for example waiting for a permission or
    // for Wi-Fi), stop it and download the files here instead.
    let lastBytes = -1;
    let lastMoved = Date.now();
    const finish = (value) => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      navigator.serviceWorker.removeEventListener('message', onMessage);
      resolve(value);
    };
    const check = async () => {
      if (finished) return;
      onProgress(Math.min(total, savedBytes + fetchJob.downloaded), total, false, true);
      if (fetchJob.downloaded !== lastBytes || document.visibilityState !== 'visible') {
        lastBytes = fetchJob.downloaded;
        lastMoved = Date.now();
      } else if (fetchJob.result === '' && Date.now() - lastMoved > BACKGROUND_STALL_MS) {
        console.warn(`Background download made no progress for ${BACKGROUND_STALL_MS / 1000} s; downloading in the page instead`);
        await fetchJob.abort().catch(() => {});
        try {
          localStorage.setItem(BACKGROUND_SKIP_KEY, String(Date.now() + BACKGROUND_SKIP_DAYS * 86400000));
        } catch {
          // Private browsing can refuse storage; it then just tries again next time.
        }
        return finish(false);
      }
      if (await allSaved()) return finish(true);
      // The browser gave up; sw.js has saved what arrived.
      if (fetchJob.result === 'failure') setTimeout(() => finish(false), 1500);
      // The browser finished but the files never showed up in storage, for
      // example because saving them failed while this page wasn't open to hear.
      if (fetchJob.result === 'success') {
        if (!doneAt) doneAt = Date.now();
        else if (Date.now() - doneAt > 30000) finish(false);
      }
    };
    const onMessage = (event) => {
      if (event.data && event.data.type === 'model-download-saved' && event.data.id === id) {
        check().then(() => finish(!event.data.failed));
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    fetchJob.addEventListener('progress', check);
    const timer = setInterval(check, 2000);
    check();
  });
}

let wakeLock = null;
let wantWakeLock = false;
async function holdScreenOn(on) {
  wantWakeLock = on;
  if (!('wakeLock' in navigator)) return;
  if (!on) {
    if (wakeLock) wakeLock.release().catch(() => {});
    wakeLock = null;
    return;
  }
  if (wakeLock || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    // Low battery mode or a browser that refuses; the download still resumes.
  }
}
// The browser drops the lock when the page is hidden; take it again on return.
document.addEventListener('visibilitychange', () => {
  if (wantWakeLock && document.visibilityState === 'visible') holdScreenOn(true);
});

// Download every weight file of a model that isn't saved yet. onProgress gets
// (bytes done, total bytes, retrying) as it goes.
async function prefetchModel(webllm, model, onProgress) {
  try {
    await holdScreenOn(true);
    await prefetchModelFiles(webllm, model, onProgress);
  } finally {
    holdScreenOn(false);
  }
}

async function prefetchModelFiles(webllm, model, onProgress) {
  if (typeof caches === 'undefined') return;
  const base = modelBaseUrl(webllm, model);
  const cache = await caches.open(MODEL_CACHE_NAME);

  const listUrl = new URL('tensor-cache.json', base).href;
  let listResponse = await cache.match(listUrl);
  if (!listResponse) {
    const fresh = await fetch(listUrl);
    if (!fresh.ok) throw new DownloadError(`HTTP ${fresh.status} for ${fileLabel(listUrl)}`);
    await cache.put(listUrl, fresh.clone());
    listResponse = fresh;
  }
  const records = (await listResponse.json()).records;
  const files = records.map((record) => ({
    url: new URL(record.dataPath, base).href,
    size: record.nbytes,
  }));

  let saved = new Set((await cache.keys()).map((request) => request.url));
  let missing = files.filter((file) => !saved.has(file.url));
  if (!missing.length) return;

  const total = files.reduce((sum, file) => sum + file.size, 0);
  let done = files.filter((file) => saved.has(file.url)).reduce((sum, file) => sum + file.size, 0);
  onProgress(done, total);

  if (await backgroundFetchModel(model, missing, done, total, onProgress, cache)) return;
  // Download whatever the browser didn't, ourselves.
  saved = new Set((await cache.keys()).map((request) => request.url));
  missing = files.filter((file) => !saved.has(file.url));
  if (!missing.length) return;
  done = files.filter((file) => saved.has(file.url)).reduce((sum, file) => sum + file.size, 0);
  onProgress(done, total);

  // Biggest files first, so the 254 MB one isn't left for last on its own.
  const queue = [...missing].sort((a, b) => b.size - a.size);
  // When one file fails for good, cancel the others, so they don't keep using
  // the connection and storage while the page tries the smaller model.
  const controller = new AbortController();
  const worker = async () => {
    while (queue.length && !controller.signal.aborted) {
      const file = queue.shift();
      try {
        const blob = await downloadFile(
          file.url,
          file.size,
          (bytes) => {
            done += bytes;
            onProgress(done, total);
          },
          controller.signal,
          () => onProgress(done, total, true)
        );
        if (controller.signal.aborted) return;
        await cache.put(
          file.url,
          new Response(blob, {
            headers: {
              'Content-Type': 'application/octet-stream',
              // Lets the storage view measure the file without reading it.
              'Content-Length': String(blob.size),
            },
          })
        );
      } catch (err) {
        if (!controller.signal.aborted) {
          controller.abort();
          throw err;
        }
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker));
}

// ---------- Saved model files ----------
//
// WebLLM saves model files in the browser's Cache API, or in IndexedDB if the
// Cache API ran out of room, under stores named "webllm/model", "webllm/wasm"
// and "webllm/config". Without cleanup, a phone could keep the 0.8B after
// switching to the 2B, or a second copy of a model in the other store.

const STORE_PREFIX = 'webllm/';
// A model that downloaded but couldn't run on this device (for example, not
// enough graphics memory) is skipped for a while, so the page doesn't download
// it again on every visit only to fall back again.
const SKIP_KEY = 'ai-assistant-skip-model';
const SKIP_DAYS = 30;

function skippedModelId() {
  try {
    const saved = JSON.parse(localStorage.getItem(SKIP_KEY) || 'null');
    return saved && saved.until > Date.now() ? saved.id : null;
  } catch {
    return null;
  }
}

function skipModel(model) {
  try {
    localStorage.setItem(
      SKIP_KEY,
      JSON.stringify({ id: model.id, until: Date.now() + SKIP_DAYS * 86400000 })
    );
  } catch {
    // Private browsing can block localStorage. Not worth failing over.
  }
}

async function modelStoreNames() {
  if (typeof caches === 'undefined') return [];
  return (await caches.keys()).filter((name) => name.startsWith(STORE_PREFIX));
}

// Every site on bell-kevin.github.io shares this browser storage, so only
// files of this chatbot's own models are ever touched. A file belongs to a
// model when its address has the model's name in it (its download folder and
// its compiled program both do).
function modelOfUrl(url) {
  return Object.values(MODELS).find((model) => url.includes(model.id)) || null;
}

// The WebLLM IndexedDB stores that exist. Only browsers that can list their
// databases are checked, so nothing new is created just to look.
async function indexedDbStoreNames() {
  if (typeof indexedDB === 'undefined' || !indexedDB.databases) return [];
  try {
    return (await indexedDB.databases())
      .map((db) => db.name)
      .filter((name) => name && name.startsWith(STORE_PREFIX));
  } catch {
    return [];
  }
}

// Remove a model's files from the IndexedDB stores, if any exist.
async function deleteFromIndexedDb(webllm, model) {
  if (!(await indexedDbStoreNames()).length) return;
  await webllm
    .deleteModelAllInfoInCache(model.id, { ...webllm.prebuiltAppConfig, cacheBackend: 'indexeddb' })
    .catch(() => {});
}

// Whether any of this chatbot's model files are saved in IndexedDB.
async function hasIndexedDbCopy() {
  for (const name of await indexedDbStoreNames()) {
    const found = await new Promise((resolve) => {
      const open = indexedDB.open(name);
      open.onerror = () => resolve(false);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('urls')) {
          db.close();
          return resolve(false);
        }
        const request = db.transaction('urls').objectStore('urls').getAllKeys();
        request.onsuccess = () => {
          db.close();
          resolve(request.result.some((key) => modelOfUrl(String(key))));
        };
        request.onerror = () => {
          db.close();
          resolve(false);
        };
      };
    });
    if (found) return true;
  }
  return false;
}

// Delete this chatbot's saved files except those of the models in keepModels.
// Only the store WebLLM is using keeps anything; a copy in the other store is
// never read again, so it all goes. Returns the bytes removed from the Cache API.
async function removeUnusedModelFiles(webllm, keepModels, cacheBackend) {
  let removed = 0;
  for (const name of await modelStoreNames()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const owner = modelOfUrl(request.url);
      if (!owner) continue;
      if (cacheBackend === 'cache' && keepModels.includes(owner)) continue;
      const response = await cache.match(request);
      removed += Number((response && response.headers.get('Content-Length')) || 0);
      await cache.delete(request);
    }
  }
  for (const model of Object.values(MODELS)) {
    if (cacheBackend === 'indexeddb' && keepModels.includes(model)) continue;
    await deleteFromIndexedDb(webllm, model);
  }
  return removed;
}

// How much this chatbot's saved model files take up in the Cache API, by model.
async function measureModelFiles() {
  const byModel = new Map();
  let total = 0;
  for (const name of await modelStoreNames()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const model = modelOfUrl(request.url);
      if (!model) continue;
      const response = await cache.match(request);
      if (!response) continue;
      let size = Number(response.headers.get('Content-Length') || 0);
      if (!size) size = (await response.blob()).size;
      byModel.set(model.label, (byModel.get(model.label) || 0) + size);
      total += size;
    }
  }
  // Slow mode's model is kept by wllama in the browser's private file storage.
  for (const entry of await slowModeFiles()) {
    const label = `${CPU_MODEL.label} (slow mode)`;
    byModel.set(label, (byModel.get(label) || 0) + entry.size);
    total += entry.size;
  }
  return { byModel, total, indexedDbCopy: await hasIndexedDbCopy() };
}

// The slow-mode model files that are saved, if any. Only looks when this
// browser has used slow mode, so other visitors don't load wllama for it.
const SLOW_MODE_USED_KEY = 'ai-assistant-slow-mode-used';
async function slowModeFiles() {
  try {
    if (!localStorage.getItem(SLOW_MODE_USED_KEY)) return [];
    const { CacheManager } = await import(WLLAMA_URL);
    return await new CacheManager().list();
  } catch {
    return [];
  }
}

async function deleteSlowModeFiles() {
  try {
    if (!localStorage.getItem(SLOW_MODE_USED_KEY)) return;
    const { CacheManager } = await import(WLLAMA_URL);
    await new CacheManager().clear();
    localStorage.removeItem(SLOW_MODE_USED_KEY);
  } catch (err) {
    console.warn('Could not delete the slow-mode model', err);
  }
}

function formatBytes(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} bytes`;
}

// Turn WebLLM's progress text into something short and readable.
function describeProgress(report, model, cached) {
  const text = (report && report.text) || '';
  const match = text.match(/(\d+)MB (fetched|loaded)\. (\d+)% completed/);
  if (match) {
    const [, mb, kind, pct] = match;
    return kind === 'fetched'
      ? { text: `Downloading ${model.label}: ${mb} MB of ${model.size.replace('about ', '~')} (${pct}%)`, progress: pct / 100 }
      : { text: `Loading ${model.label} into memory... ${pct}%`, progress: pct / 100 };
  }
  if (/Finish loading/i.test(text)) {
    return { text: `Starting ${model.label}...`, progress: 1 };
  }
  return { text: cached ? `Loading ${model.label}...` : `Starting download of ${model.label} (${model.size})...`, progress: -1 };
}

// Turn the small set of Markdown that chat models use (bold, italics, code,
// lists, headings, paragraphs) into HTML. Everything is escaped first, so the
// model's text can't add its own HTML to the page.
function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderInline(text) {
  // Odd pieces are inside backticks: show them as code, untouched.
  return text
    .split('`')
    .map((piece, index) => {
      if (index % 2 === 1) return `<code>${piece}</code>`;
      return piece
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    })
    .join('');
}

function renderMarkdown(markdown) {
  const parts = escapeHtml(markdown).split(/```/);
  let html = '';
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      // Inside a code fence: drop the language name on the first line.
      html += `<pre><code>${part.replace(/^[\w+-]*\n/, '')}</code></pre>`;
      return;
    }
    let list = null;
    let paragraph = [];
    const flushParagraph = () => {
      if (paragraph.length) html += `<p>${paragraph.map(renderInline).join('<br>')}</p>`;
      paragraph = [];
    };
    const closeList = () => {
      if (list) html += `</${list}>`;
      list = null;
    };
    part.split('\n').forEach((line) => {
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
      const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
      if (bullet || numbered) {
        flushParagraph();
        const type = bullet ? 'ul' : 'ol';
        if (list !== type) {
          closeList();
          html += `<${type}>`;
          list = type;
        }
        // Keep the model's own numbers, so steps split by blank lines
        // don't all show as 1.
        html += bullet
          ? `<li>${renderInline(bullet[1])}</li>`
          : `<li value="${numbered[1]}">${renderInline(numbered[2])}</li>`;
      } else if (heading) {
        flushParagraph();
        closeList();
        html += `<p><strong>${renderInline(heading[1])}</strong></p>`;
      } else if (!line.trim()) {
        flushParagraph();
        closeList();
      } else {
        closeList();
        paragraph.push(line);
      }
    });
    flushParagraph();
    closeList();
  });
  return html;
}

function isStorageError(err) {
  return /quota|storage|disk full|no space/i.test(
    errorText(err) + ' ' + (err && err.name ? err.name : '')
  );
}

function errorDetails(err) {
  const text = errorText(err).replace(/\s+/g, ' ').trim();
  return text ? ` (Details: ${text.slice(0, 160)})` : '';
}

// DuckDuckGo and in-app browsers on Android run on Android's WebView, which
// often can't run WebGPU models even when Chrome on the same phone can.
function browserHint() {
  const ua = navigator.userAgent || '';
  if (/DuckDuckGo|; wv\)/i.test(ua)) {
    return ' This browser is built on Android WebView, which often can\'t run the model. Opening this page in Chrome should work.';
  }
  return '';
}

// Questions offered while the model downloads or loads; each has an instant
// answer. The first four come first, then the groups below take turns, with
// a famous American or a famous computer scientist every third question.
const FIRST_TIPS = [
  "What's the weather this weekend?",
  'When is sunset today?',
  'Convert 100 dollars to euros',
  'When is Thanksgiving?',
];
const FAMOUS_AMERICANS = [
  'George Washington', 'Benjamin Franklin', 'Abraham Lincoln', 'Thomas Jefferson',
  'Harriet Tubman', 'Thomas Edison', 'Martin Luther King Jr.', 'Amelia Earhart',
  'Theodore Roosevelt', 'Rosa Parks', 'Frederick Douglass', 'Neil Armstrong',
  'Mark Twain', 'Susan B. Anthony', 'John F. Kennedy', 'Alexander Hamilton',
  'Sacagawea', 'Franklin D. Roosevelt', 'Helen Keller', 'Paul Revere',
  'Jackie Robinson', 'George Washington Carver', 'Clara Barton', 'Eleanor Roosevelt',
  'Ulysses S. Grant', 'Walt Disney', 'Babe Ruth', 'Sally Ride',
  'John Adams', 'Louis Armstrong',
].map((name) => `Who was ${name}?`);
// Living people are asked about with "Who is".
const COMPUTER_PEOPLE = [
  'Who was Alan Turing?', 'Who was Grace Hopper?', 'Who is Linus Torvalds?', 'Who was Dennis Ritchie?',
  'Who is Tim Berners-Lee?', 'Who is Donald Knuth?', 'Who was John von Neumann?', 'Who was Steve Jobs?',
  'Who is Ken Thompson?', 'Who was Edsger Dijkstra?', 'Who is Guido van Rossum?', 'Who was Charles Babbage?',
  'Who is Bjarne Stroustrup?', 'Who was Claude Shannon?', 'Who is Steve Wozniak?', 'Who was Seymour Cray?',
  'Who is Barbara Liskov?', 'Who is James Gosling?', 'Who was Frances Allen?', 'Who is Vint Cerf?',
  'Who is Brian Kernighan?', 'Who was Niklaus Wirth?', 'Who is Richard Stallman?', 'Who was Katherine Johnson?',
  'Who is Bill Gates?', 'Who was John Backus?',
];
const OTHER_TIPS = [
  [
    'Any weather alerts near me?', 'How is the air quality today?', 'What happened on this day in history?',
    'Who wrote The Hobbit?', 'Any earthquakes near me?', "What's the UV index today?",
    'What books did Mark Twain write?', 'Any earthquakes in the world this week?', 'Who wrote Pride and Prejudice?',
    'What happened on July 4?', 'What books did Agatha Christie write?', 'Who wrote Frankenstein?',
  ],
  [
    'When is Easter?', "When is Mother's Day?", 'When is the Fourth of July?', 'When is Memorial Day?',
    'When is Halloween?', 'When is Labor Day?', "When is Valentine's Day?", 'When is Pioneer Day?',
    "When is Father's Day?", 'When is Veterans Day?', 'When is Martin Luther King Jr. Day?', 'When is Juneteenth?',
  ],
  [
    'What does ephemeral mean?', 'What does serendipity mean?', 'What does ubiquitous mean?',
    'What does quixotic mean?', 'What does resilient mean?', 'What does eloquent mean?',
    'What does petrichor mean?', 'What does melancholy mean?', 'What does gregarious mean?',
    'What does nostalgia mean?', 'What does tenacious mean?', 'What does whimsical mean?',
  ],
  [
    'How many miles is 10 km?', 'What is 15% of 80?', 'Convert 70 degrees Fahrenheit to Celsius',
    'How many kilograms is 150 pounds?', 'What is the square root of 144?', 'How many liters is a gallon?',
    'What is 20% of 45?', 'How many centimeters is 6 feet?', 'What is 12 times 15?',
    'How many cups in a liter?', 'Convert 30 Celsius to Fahrenheit', 'How many feet is 100 meters?',
  ],
  [
    'Convert 50 euros to dollars', "What's the weather today?", 'When is sunrise tomorrow?',
    'Convert 20 pounds to dollars', "What's the weather tomorrow?", 'What is the date today?',
    'Convert 100 dollars to Canadian dollars', 'When is sunset tomorrow?', 'Convert 100 dollars to yen',
    'What time is it?', 'Convert 100 dollars to Mexican pesos', 'Who was Marie Curie?',
  ],
];
function buildTips() {
  const tips = [...FIRST_TIPS];
  // Famous Americans and computer people take turns in the people slot.
  const americans = [...FAMOUS_AMERICANS];
  const computing = [...COMPUTER_PEOPLE];
  const people = [];
  while (americans.length || computing.length) {
    if (americans.length) people.push(americans.shift());
    if (computing.length) people.push(computing.shift());
  }
  const groups = OTHER_TIPS.map((group) => [...group]);
  let nextGroup = 0;
  for (let turn = 0; people.length || groups.some((group) => group.length); turn++) {
    const others = groups.filter((group) => group.length);
    if ((turn % 3 === 0 && people.length) || !others.length) {
      tips.push(people.shift());
    } else {
      const group = others[nextGroup++ % others.length];
      tips.push(group.shift());
    }
  }
  return [...new Set(tips)];
}
const WAIT_TIPS = buildTips();

// "about 3 min left" from the download speed over the last 20 seconds.
function timeLeft(samples, done, total) {
  const now = Date.now();
  samples.push({ at: now, done });
  while (samples.length > 2 && now - samples[0].at > 20000) samples.shift();
  const first = samples[0];
  const seconds = (now - first.at) / 1000;
  if (seconds < 5 || done <= first.done) return '';
  const left = (total - done) / ((done - first.done) / seconds);
  if (left < 60) return 'less than a minute left';
  const minutes = Math.round(left / 60);
  return minutes > 60 ? 'over an hour left' : `about ${minutes} min left`;
}

// The conversation is kept in this browser for a week, up to its last 60
// messages.
const CONVERSATION_KEY = 'ai-assistant-conversation';
const CONVERSATION_DAYS = 7;
const CONVERSATION_MAX_ENTRIES = 60;

class ChatBot {
  constructor() {
    // Ready ahead of time, so a download can run with the screen off.
    registerServiceWorker();
    this.engine = null;
    this.enginePromise = null;
    this.model = null;
    this.chatHistory = [];
    this.loadAttempt = 0;
    this.initializeElements();
    this.initializeEventListeners();
    this.initializeTheme();
    this.messageHistory = [];
    this.isTyping = false;
    this.restoreConversation();
    // Known early, so a browser that will use slow mode's 0.8B gets the same
    // answers from the facts before the model has loaded.
    canUseGpu().then((ok) => {
      this.noGpu = !ok;
    });
    this.checkForNewVersion();
    this.loadIfSaved();
  }

  // ---------- Keeping the conversation ----------
  //
  // The conversation is saved in this browser, so it comes back when the page
  // reloads, for example after a phone's browser closed the tab to free
  // memory. The trash can button deletes it. Old conversations expire.

  saveConversation() {
    try {
      const entries = this.transcript.slice(-CONVERSATION_MAX_ENTRIES);
      localStorage.setItem(
        CONVERSATION_KEY,
        JSON.stringify({ savedAt: Date.now(), entries, chat: this.chatHistory.slice(-CONVERSATION_MAX_ENTRIES) })
      );
    } catch {
      // Private browsing or a full storage can refuse; the chat still works.
    }
  }

  // Remember a shown message: { sender, text, markdown, sources, calculation }.
  remember(entry) {
    this.transcript.push({ ...entry, at: Date.now() });
    this.saveConversation();
  }

  restoreConversation() {
    this.transcript = [];
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(CONVERSATION_KEY) || 'null');
    } catch {
      saved = null;
    }
    if (!saved || !Array.isArray(saved.entries) || Date.now() - saved.savedAt > CONVERSATION_DAYS * 86400000) {
      this.forgetConversation();
      return;
    }
    if (!saved.entries.length) return;
    this.showMessagesContainer();
    for (const entry of saved.entries) {
      const bubble = this.addMessage(entry.markdown ? '' : String(entry.text || ''), entry.sender === 'user' ? 'user' : 'bot');
      if (entry.markdown) bubble.innerHTML = renderMarkdown(String(entry.text || ''));
      const time = bubble.parentElement.querySelector('.message-time');
      if (time && entry.at) time.textContent = this.formatTime(new Date(entry.at));
      if (entry.sender !== 'user') this.addSources(bubble, entry.sources, entry.calculation);
    }
    this.transcript = saved.entries;
    this.chatHistory = Array.isArray(saved.chat) ? saved.chat : [];
  }

  forgetConversation() {
    this.transcript = [];
    try {
      localStorage.removeItem(CONVERSATION_KEY);
    } catch {
      // Nothing saved to remove.
    }
  }

  // Start loading the model as soon as the page opens, downloading it first if
  // it isn't saved yet, so it's often ready by the first question that needs
  // it. Instant answers (weather, math, words and the rest) never wait on it.
  async loadIfSaved() {
    this.loadEngine().catch((err) => console.warn('Model could not load on page open', err));
  }

  // GitHub Pages lets browsers keep the page for up to 10 minutes, and some
  // keep it longer, so a reload can bring back an older version. At page open,
  // ask for the newest page, which also refreshes the browser's saved copy,
  // and if it names a newer version, reload once into it. The conversation
  // is saved, so it comes back, and a download picks up where it stopped.
  async checkForNewVersion() {
    try {
      const response = await fetch(window.location.pathname, { cache: 'reload' });
      if (!response.ok) return;
      const match = (await response.text()).match(/script\.js\?v=([\w.-]+)/);
      const latest = match && match[1];
      if (!latest || latest === ASSET_VERSION) return;
      const key = 'ai-assistant-reloaded-for';
      if (sessionStorage.getItem(key) === latest) return;
      // Only while nothing has been asked since the page opened, and nothing
      // is typed in the message box, so a question being written isn't lost.
      if (this.askedSinceOpen || this.messageInput.value.trim()) return;
      sessionStorage.setItem(key, latest);
      window.location.reload();
    } catch {
      // Offline or blocked: keep the version that's open.
    }
  }

  initializeElements() {
    // Main elements
    this.welcomeSection = document.getElementById('welcomeSection');
    this.messagesContainer = document.getElementById('messagesContainer');
    this.messages = document.getElementById('messages');
    this.messageInput = document.getElementById('messageInput');
    this.sendBtn = document.getElementById('sendBtn');
    this.loadingOverlay = document.getElementById('loadingOverlay');
    this.toastContainer = document.getElementById('toastContainer');
    
    // Header elements
    this.themeToggle = document.getElementById('themeToggle');
    this.clearChat = document.getElementById('clearChat');
    this.storageBtn = document.getElementById('storageBtn');
    this.storagePanel = document.getElementById('storagePanel');
    this.storageSummary = document.getElementById('storageSummary');
    this.storageClearBtn = document.getElementById('storageClearBtn');
    this.storageCloseBtn = document.getElementById('storageCloseBtn');
    
    // Input elements
    this.charCount = document.getElementById('charCount');
    this.modelStatus = document.getElementById('modelStatus');
    this.progressBar = document.getElementById('modelProgress');
    this.progressFill = document.getElementById('modelProgressFill');
    
    // Suggestion chips
    this.suggestionChips = document.querySelectorAll('.suggestion');
  }

  initializeEventListeners() {
    // Send message events
    this.sendBtn.addEventListener('click', () => this.handleSendMessage());
    this.messageInput.addEventListener('keydown', (e) => this.handleKeyDown(e));
    this.messageInput.addEventListener('input', () => this.handleInputChange());
    
    // Header actions
    this.themeToggle.addEventListener('click', () => this.toggleTheme());
    this.storageBtn.addEventListener('click', () =>
      this.storagePanel.hidden ? this.openStoragePanel() : this.closeStoragePanel()
    );
    this.storageCloseBtn.addEventListener('click', () => this.closeStoragePanel());
    this.storageClearBtn.addEventListener('click', () => this.clearDownloadedModels());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.storagePanel.hidden) this.closeStoragePanel();
    });
    document.addEventListener('click', (e) => {
      if (
        !this.storagePanel.hidden &&
        !this.storagePanel.contains(e.target) &&
        !this.storageBtn.contains(e.target)
      ) {
        this.closeStoragePanel();
      }
    });
    this.clearChat.addEventListener('click', () => this.clearConversation());
    
    // Suggestion chips
    this.suggestionChips.forEach(chip => {
      chip.addEventListener('click', () => {
        const message = chip.dataset.message;
        this.messageInput.value = message;
        this.handleInputChange();
        this.handleSendMessage();
      });
    });

    // Auto-resize textarea
    this.messageInput.addEventListener('input', () => this.autoResizeTextarea());

    // Start loading the model as soon as the visitor shows interest, so it is
    // often ready by the time they finish typing. Only a model that's already saved: a download waits for a question
    // that needs the model, since many are answered without it.
    const warmUp = () => this.loadEngine({ onlySaved: true }).catch(() => {});
    this.messageInput.addEventListener('focus', warmUp, { once: true });
    this.suggestionChips.forEach((chip) => chip.addEventListener('pointerdown', warmUp, { once: true }));
  }

  initializeTheme() {
    const savedTheme = localStorage.getItem('chatbot-theme') || 'light';
    this.setTheme(savedTheme);
  }

  handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.handleSendMessage();
    }
  }

  handleInputChange() {
    const value = this.messageInput.value.trim();
    const length = this.messageInput.value.length;
    
    // Update character count
    this.charCount.textContent = `${length}/2000`;
    
    // Update send button state. While a question only waits for the model to
    // load, another one can still be sent.
    this.sendBtn.disabled = !value || (this.isTyping && !this.waitingForModel);
    
    this.charCount.classList.toggle('near-limit', length > 1500);

    // Update character count color
    if (length > 1800) {
      this.charCount.style.color = 'var(--error-color)';
    } else if (length > 1500) {
      this.charCount.style.color = 'var(--warning-color)';
    } else {
      this.charCount.style.color = 'var(--text-tertiary)';
    }
  }

  autoResizeTextarea() {
    this.messageInput.style.height = 'auto';
    this.messageInput.style.height = Math.min(this.messageInput.scrollHeight, 128) + 'px';
  }

  async handleSendMessage() {
    const message = this.messageInput.value.trim();
    if (!message || (this.isTyping && !this.waitingForModel)) return;

    // A question asked while the last one still waits for the model: one with
    // an instant answer is answered alongside it, and the waiting question
    // keeps waiting. Any other question goes ahead and the waiting one is let
    // go (the model keeps loading).
    if (this.waitingForModel) {
      this.messageInput.value = '';
      this.handleInputChange();
      this.autoResizeTextarea();
      const early = await this.lookUp(message).catch(() => null);
      const instant = this.instantAnswer(early);
      if (instant && this.waitingForModel) {
        this.addMessage(message, 'user');
        this.remember({ sender: 'user', text: message });
        this.showQuickAnswer(message, instant);
        this.keepTypingIndicatorLast();
        return;
      }
      // The waiting question started its answer meanwhile; keep this one in
      // the box until that answer is done.
      if (!this.waitingForModel && this.isTyping) {
        this.messageInput.value = message;
        this.handleInputChange();
        return;
      }
      if (this.waitingForModel) this.stopWaiting();
      this.messageInput.value = message;
    }
    this.askedSinceOpen = true;
    this.sendId = (this.sendId || 0) + 1;
    const sendId = this.sendId;
    const stillCurrent = () => sendId === this.sendId;

    // Hide welcome section and show messages
    this.showMessagesContainer();

    // Add user message
    this.addMessage(message, 'user');
    this.remember({ sender: 'user', text: message });

    // Clear input
    this.messageInput.value = '';
    this.handleInputChange();
    this.autoResizeTextarea();

    // Show typing indicator
    this.showTypingIndicator();

    try {
      // Look facts up while the model loads, so the two waits overlap.
      const lookup = this.lookUp(message);
      // Start a saved model loading right away. A model that isn't saved yet
      // is downloaded only if this question needs it, below.
      this.loadEngine({ onlySaved: true }).catch(() => {});

      // A plain question about the weather, a word, a calculation, a unit
      // conversion, the date or time, or who someone is gets its answer
      // straight from the lookup, loaded model or not: the model would only
      // reword the same facts, and on a phone that takes several seconds. If
      // the model is still loading, it keeps loading for the next question.
      {
        const early = await lookup;
        if (!stillCurrent()) return;
        const instant = this.instantAnswer(early);
        if (instant) {
          this.hideTypingIndicator();
          this.showQuickAnswer(message, instant);
          this.isTyping = false;
          this.handleInputChange();
          return;
        }
      }

      // The model is still downloading or loading; offer instant questions
      // while this one waits for it.
      // Only after a couple of seconds, so a quick load doesn't flash them.
      if (!this.engine) {
        setTimeout(() => {
          if (!this.engine && this.waitingForModel && stillCurrent()) this.showWaitTips();
        }, 2000);
      }
      const engine = await this.loadEngine();
      if (!stillCurrent()) return;
      // A browser that fell back from the 2B to the 0.8B is only known once a
      // model has loaded, so check again for an answer from the facts.
      {
        const instant = this.instantAnswer(await lookup);
        if (instant) {
          this.hideTypingIndicator();
          this.showQuickAnswer(message, instant);
          this.isTyping = false;
          this.handleInputChange();
          return;
        }
      }
      const { facts, sources, calculation } = await lookup;
      const messages = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...this.recentHistory(message),
        { role: 'user', content: this.withFacts(message, facts) },
      ];

      const stream = await engine.chat.completions.create({
        messages,
        stream: true,
        // Slow mode writes a word or so a second, so its answers stay short.
        max_tokens: engine.cpu ? 250 : MAX_REPLY_TOKENS,
        ...SAMPLING,
        extra_body: { enable_thinking: false },
      });

      // Keep the "thinking" dots up until the first words of the answer
      // arrive, since reading the question can take a few seconds on a phone.
      let bubble = null;
      let raw = '';
      // Redraw the answer at most a few times a second instead of on every
      // word, which keeps a phone's browser responsive during long answers.
      let lastDraw = 0;
      for await (const chunk of stream) {
        raw += (chunk.choices[0] && chunk.choices[0].delta.content) || '';
        const visible = this.cleanReply(raw);
        if (!visible) continue;
        if (!bubble) {
          this.hideTypingIndicator();
          this.isTyping = true;
          this.handleInputChange();
          bubble = this.addMessage('', 'bot');
          this.keepAnswerStartInView(bubble);
        }
        const now = performance.now();
        if (now - lastDraw < 150) continue;
        lastDraw = now;
        bubble.innerHTML = renderMarkdown(visible);
        this.scrollToBottom();
      }
      if (!bubble) {
        this.hideTypingIndicator();
        bubble = this.addMessage('', 'bot');
      }
      const reply = this.cleanReply(raw) || 'Sorry, I could not come up with an answer. Please try asking another way.';
      bubble.innerHTML = renderMarkdown(reply);
      this.addSources(bubble, sources, calculation);
      this.chatHistory.push({ role: 'user', content: message }, { role: 'assistant', content: reply });
      this.remember({ sender: 'bot', text: reply, markdown: true, sources, calculation });
      this.isTyping = false;
      this.handleInputChange();
    } catch (error) {
      // A question that was let go for a newer one has nothing to show.
      if (!stillCurrent()) return;
      this.hideTypingIndicator();
      this.isTyping = false;
      this.handleInputChange();
      const text = error.userMessage || 'Sorry, I encountered an error. Please try again.';
      this.addMessage(text, 'bot');
      this.remember({ sender: 'bot', text });
      if (!error.userMessage) {
        this.showToast('Error', error.message, 'error');
      }
      console.error('Chat error:', error);
    }
  }

  // Facts for this question from lookups.js. A lookup that fails just leaves
  // its fact out, so the model can still answer.
  async lookUp(message) {
    try {
      const lookups = await import(LOOKUPS_URL);
      // "What about tomorrow?" after a weather question is looked up as the
      // weather for tomorrow.
      const asked = lookups.followUpQuestion(message, this.lastLookupQuestion) || message;
      // The 2B gets more of an article for a cause no one sentence states.
      if (lookups.setAnswerModel) lookups.setAnswerModel({ large: !this.usesSmallModel() });
      const found = await lookups.lookUp(asked);
      this.lastLookupQuestion =
        found.quickAnswer || found.readyAnswer || found.calculation || found.sources.length ? asked : null;
      return found;
    } catch (err) {
      console.warn('Lookups unavailable', err);
      return { facts: [], sources: [], calculation: null, quickAnswer: null };
    }
  }

  // Put the looked-up facts ahead of the question. Only this turn gets them;
  // the history keeps the plain question.
  withFacts(message, facts) {
    if (!facts.length) return message;
    return (
      'Facts looked up just now. They are correct and up to date, so trust them over ' +
      'your own memory, and only mention the ones that help answer:\n' +
      facts.map((fact) => `- ${fact}`).join('\n') +
      `\n\nQuestion: ${message}`
    );
  }

  // Small lines under an answer: "Calculated" when the page did the math, and
  // what was looked up where, like "Weather from Open-Meteo". Built from text
  // nodes so a source's title can't add HTML to the page.
  addSources(bubble, sources, calculation) {
    let after = bubble;
    if (calculation) {
      const calc = document.createElement('div');
      calc.className = 'message-sources message-calculated';
      const icon = document.createElement('i');
      icon.className = 'fas fa-calculator';
      icon.setAttribute('aria-hidden', 'true');
      calc.append(icon, ` Calculated: ${calculation}`);
      after.insertAdjacentElement('afterend', calc);
      after = calc;
    }
    if (!sources || !sources.length) return;
    const line = document.createElement('div');
    line.className = 'message-sources';
    sources.forEach((source, index) => {
      if (index) line.append(' · ');
      line.append(`${source.kind || 'Source'} from `);
      const link = document.createElement('a');
      link.href = source.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = source.label;
      line.append(link);
    });
    after.insertAdjacentElement('afterend', line);
  }

  // The most recent complete question-and-answer pairs that fit the budget
  // together with the new message.
  recentHistory(newMessage) {
    let used = newMessage.length;
    // Slow mode reads the conversation slowly too, so it gets less of it.
    const budget = this.engine && this.engine.cpu ? 1200 : HISTORY_BUDGET;
    const kept = [];
    for (let i = this.chatHistory.length - 2; i >= 0; i -= 2) {
      const pair = this.chatHistory.slice(i, i + 2);
      const size = pair.reduce((total, m) => total + m.content.length, 0);
      if (used + size > budget) break;
      used += size;
      kept.unshift(...pair);
    }
    return kept;
  }

  // Remove any "thinking" section the model adds before its answer.
  cleanReply(text) {
    return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
  }

  // onlySaved: when the page loads the model on its own at page open, it uses
  // only models already saved on the device and never starts a download. A
  // question from the visitor lifts that, even while that load is running.
  loadEngine({ onlySaved = false } = {}) {
    if (!onlySaved) this.onlySaved = false;
    if (this.enginePromise) return this.enginePromise;
    this.onlySaved = onlySaved;

    this.enginePromise = (async () => {
      if (FORCE_SLOW_MODE || !(await canUseGpu())) return this.loadCpuEngine();

      const webllm = await import(WEBLLM_URL);
      // Skip a model that downloaded but couldn't run here recently.
      const skipped = skippedModelId();
      const models = modelsInOrder().filter((m) => m.id !== skipped);

      // Try each model with the browser's Cache API first. If the browser runs
      // out of room for it there, try again with IndexedDB, which some
      // browsers give more space.
      const attempts = [];
      for (const model of models) {
        attempts.push({ model, cacheBackend: 'cache' }, { model, cacheBackend: 'indexeddb' });
      }

      let lastError;
      for (let i = 0; i < attempts.length; i++) {
        const { model, cacheBackend } = attempts[i];
        const isStorageRetry = cacheBackend === 'indexeddb';
        if (isStorageRetry && !isStorageError(lastError)) continue;

        // The weight download already retries on its own (DownloadError), so
        // these tries are for the few smaller files WebLLM still fetches.
        // Files that finished are saved, so trying again picks up from there.
        for (let tryNumber = 1; tryNumber <= NETWORK_RETRIES; tryNumber++) {
          try {
            return await this.loadModel(webllm, model, cacheBackend);
          } catch (err) {
            lastError = err;
            console.warn(`Could not load ${model.id} (${cacheBackend}, try ${tryNumber})`, err);
            const retry =
              isNetworkError(err) && err.name !== 'DownloadError' && tryNumber < NETWORK_RETRIES;
            if (!retry) break;
            this.setStatus(`Connection dropped, trying again (${tryNumber + 1} of ${NETWORK_RETRIES})...`, -1);
            await sleep(2000 * tryNumber);
          }
        }
        // Without a usable GPU the smaller model won't load either. Anything
        // else, a download that keeps failing included, is worth trying the
        // smaller model for: it is under half the size and may already be saved.
        if (isNoGpuError(lastError) || (lastError && lastError.notSaved)) break;
        // The model's files are saved but it couldn't run here, likely for lack
        // of graphics memory. Remember that, so later visits don't download it
        // again only to fail the same way.
        if (
          model === MODELS.large &&
          !lastError.notSaved &&
          !isNetworkError(lastError) &&
          !isStorageError(lastError)
        ) {
          skipModel(model);
        }
        const next = attempts.slice(i + 1).find((a) => a.cacheBackend === 'cache');
        if (next && next.model !== model && !isStorageError(lastError)) {
          this.setStatus(`Couldn't load ${model.label}, switching to ${next.model.label}...`, -1);
        }
      }

      const err = lastError || new Error('Could not load the AI model');
      // The graphics chip turned out not to be usable after all: use slow mode.
      if (isNoGpuError(err) && !this.onlySaved) return this.loadCpuEngine();
      if (isNoGpuError(err)) {
        err.userMessage = NO_WEBGPU_MESSAGE + browserHint();
      } else if (isNetworkError(err)) {
        err.userMessage =
          "Sorry, the AI model's download kept getting interrupted. Please check your internet " +
          'connection and try again. A VPN, ad blocker or private DNS setting can also block the ' +
          "site the model downloads from (huggingface.co)." + errorDetails(err);
      } else if (isStorageError(err)) {
        err.userMessage =
          "Sorry, this browser didn't give the page enough storage space to save the AI model. " +
          'Freeing up space on the device or using Chrome usually fixes this.' +
          browserHint() + errorDetails(err);
      } else {
        err.userMessage =
          "Sorry, the AI model couldn't load in this browser. The device may not have enough " +
          'graphics memory, or the download was interrupted. Please try again, or use Chrome.' +
          browserHint() + errorDetails(err);
      }
      throw err;
    })();

    // Let a later message try again if loading failed.
    this.enginePromise.catch(() => {
      this.enginePromise = null;
      this.loadAttempt++;
      this.setStatus('Runs in your browser', null);
    });
    return this.enginePromise;
  }

  async loadModel(webllm, model, cacheBackend) {
    const attempt = ++this.loadAttempt;
    const appConfig = { ...webllm.prebuiltAppConfig, cacheBackend };
    const cached = await webllm.hasModelInCache(model.id, appConfig).catch(() => false);
    if (this.onlySaved && !cached) {
      // Loading on its own at page open: a model that isn't saved waits for
      // the visitor instead of being downloaded.
      const err = new Error(`${model.label} isn't saved on this device`);
      err.notSaved = true;
      throw err;
    }
    const start = describeProgress(null, model, cached);
    this.setStatus(start.text, start.progress);

    // Once the weights are saved, WebLLM's remaining steps are loading, not
    // downloading, so word its progress that way.
    let haveWeights = cached;
    if (!cached && cacheBackend === 'cache') {
      try {
        const speedSamples = [];
        this.downloading = true;
        if (this.waitingForModel) this.showWaitTips();
        await prefetchModel(webllm, model, (done, total, retrying, background) => {
          if (attempt !== this.loadAttempt) return;
          const report = {
            text: `${Math.round(done / 1048576)}MB fetched. ${Math.min(100, Math.floor((done * 100) / total))}% completed`,
          };
          const update = describeProgress(report, model, false);
          const left = timeLeft(speedSamples, done, total);
          const withLeft = left ? `${update.text}, ${left}` : update.text;
          // Say so when the connection dropped, so a pause doesn't look stuck.
          const text = retrying
            ? `Connection dropped at ${Math.round(done / 1048576)} MB, picking up where it left off...`
            : background
              ? `${withLeft}. It keeps going with the screen off.`
              : withLeft;
          this.setStatus(text, update.progress);
        });
      } catch (err) {
        this.loadAttempt++;
        this.downloading = false;
        throw err;
      }
      this.downloading = false;
      haveWeights = true;
    }

    const worker = new Worker(new URL(`worker.js?v=${ASSET_VERSION}`, window.location.href), { type: 'module' });
    // WebLLM doesn't notice if the worker itself fails to start, so listen
    // for that here instead of waiting forever.
    const workerFailed = new Promise((_, reject) => {
      worker.addEventListener('error', (event) => {
        reject(new Error(`The model worker failed: ${event.message || 'unknown error'}`));
      });
    });

    try {
      const engine = await Promise.race([
        webllm.CreateWebWorkerMLCEngine(worker, model.id, {
          appConfig,
          initProgressCallback: (report) => {
            // Progress messages can still arrive after a failed attempt.
            if (attempt !== this.loadAttempt) return;
            const update = describeProgress(report, model, haveWeights);
            this.setStatus(update.text, update.progress);
          },
        }),
        workerFailed,
      ]);
      this.engine = engine;
      this.model = model;
      this.clearMoreTips();
      this.worker = worker;
      this.cacheBackend = cacheBackend;
      this.setStatus(
        IN_APP_BROWSER && model === MODELS.small
          ? `Running ${model.label} in your browser (Chrome runs the larger 2B)`
          : `Running ${model.label} in your browser`,
        null
      );
      // Ask the browser to keep the saved model when it's short on space.
      // Browsers that don't offer this, or say no, just carry on as before.
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      // Clean up in the background; a failure here never affects the chat.
      this.cleanUpModelFiles(webllm, model, cacheBackend).catch((err) =>
        console.warn('Could not remove unused model files', err)
      );
      return engine;
    } catch (err) {
      this.loadAttempt++;
      worker.terminate();
      // Errors from the worker can arrive as plain strings.
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  // Slow mode: run the small model on the processor with wllama.
  async loadCpuEngine() {
    const model = CPU_MODEL;
    const { Wllama, LoggerWithoutDebug } = await import(WLLAMA_URL);
    try {
      localStorage.setItem(SLOW_MODE_USED_KEY, '1');
    } catch {
      // Private browsing; the storage panel just won't list this model.
    }
    const wllama = new Wllama({ default: WLLAMA_WASM }, { logger: LoggerWithoutDebug });
    const cached = await wllama.cacheManager
      .list()
      .then((entries) => entries.some((e) => e.metadata && e.metadata.originalURL === model.url && e.size === e.metadata.originalSize))
      .catch(() => false);
    if (this.onlySaved && !cached) {
      const err = new Error(`${model.label} isn't saved on this device`);
      err.notSaved = true;
      throw err;
    }
    const speedSamples = [];
    if (!cached) {
      this.downloading = true;
      if (this.waitingForModel) this.showWaitTips();
      holdScreenOn(true);
    }
    this.setStatus(`${SLOW_MODE_NOTE}. ${cached ? `Loading ${model.label}...` : `Starting download of ${model.label} (${model.size})...`}`, -1);
    try {
      await wllama.loadModelFromUrl(model.url, {
        n_ctx: 4096,
        n_gpu_layers: 0,
        progressCallback: ({ loaded, total }) => {
          if (!total) return;
          const pct = Math.min(100, Math.floor((loaded * 100) / total));
          const left = timeLeft(speedSamples, loaded, total);
          this.setStatus(
            `${SLOW_MODE_NOTE}. Downloading ${model.label}: ${Math.round(loaded / 1048576)} MB of ~${Math.round(total / 1048576)} MB (${pct}%)` +
              (left ? `, ${left}` : ''),
            pct / 100
          );
        },
      });
    } catch (err) {
      wllama.exit().catch(() => {});
      err.userMessage =
        "Sorry, this browser can't run the AI model on its graphics chip, and the slower version " +
        "couldn't load either. Instant answers like the weather and math still work. A recent " +
        'Chrome, Edge or Safari can run the full model.' + errorDetails(err);
      throw err;
    } finally {
      this.downloading = false;
      holdScreenOn(false);
    }
    const engine = {
      cpu: true,
      chat: {
        completions: {
          create: (options) =>
            wllama.createChatCompletion({
              messages: options.messages,
              max_tokens: options.max_tokens,
              temperature: 0,
              top_p: 1,
              repeat_penalty: options.repetition_penalty || 1.05,
              seed: 0,
              chat_template_kwargs: { enable_thinking: false },
              stream: true,
            }),
        },
      },
      unload: () => wllama.exit(),
    };
    this.engine = engine;
    this.model = model;
    this.wllama = wllama;
    this.clearMoreTips();
    this.setStatus(`${SLOW_MODE_NOTE}, so ${model.label} runs on the processor and answers take a minute or so`, null);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    return engine;
  }

  // Once a model runs, remove what it doesn't need: other copies in the other
  // store, and other models when they aren't worth keeping. The 2B's saved
  // files are kept while the 0.8B is only standing in for it after a failed
  // download, so the next visit can finish the 2B instead of starting over.
  async cleanUpModelFiles(webllm, model, cacheBackend) {
    const keep = [model];
    const standingIn = model === MODELS.small && skippedModelId() !== MODELS.large.id && !IN_APP_BROWSER;
    if (standingIn) keep.push(MODELS.large);
    const removed = await removeUnusedModelFiles(webllm, keep, cacheBackend);
    if (removed) console.info(`Removed ${formatBytes(removed)} of unused model files`);
  }

  async openStoragePanel() {
    this.storagePanel.hidden = false;
    this.storageBtn.setAttribute('aria-expanded', 'true');
    this.storageSummary.textContent = 'Checking...';
    this.storageClearBtn.disabled = true;
    try {
      const { byModel, total, indexedDbCopy } = await measureModelFiles();
      this.storageSummary.replaceChildren();
      if (!total && !indexedDbCopy) {
        this.storageSummary.textContent = 'No AI models are saved in this browser.';
        return;
      }
      for (const [label, size] of byModel) {
        const row = document.createElement('div');
        row.className = 'storage-row';
        const name = document.createElement('span');
        name.textContent = label;
        const amount = document.createElement('span');
        amount.textContent = formatBytes(size);
        row.append(name, amount);
        this.storageSummary.append(row);
      }
      if (indexedDbCopy) {
        const note = document.createElement('div');
        note.className = 'storage-row';
        note.textContent = 'Plus a backup copy in IndexedDB';
        this.storageSummary.append(note);
      }
      // Clearing while the model is still downloading or starting can't stop
      // that work cleanly, so it waits until the model is ready.
      if (this.isModelLoading()) {
        const note = document.createElement('div');
        note.className = 'storage-row';
        note.textContent = 'The model is still loading. You can clear it once it has loaded.';
        this.storageSummary.append(note);
      } else {
        this.storageClearBtn.disabled = false;
      }
    } catch (err) {
      this.storageSummary.textContent = "Couldn't read this browser's storage.";
      console.warn(err);
    }
  }

  closeStoragePanel() {
    this.storagePanel.hidden = true;
    this.storageBtn.setAttribute('aria-expanded', 'false');
  }

  isModelLoading() {
    return Boolean(this.enginePromise) && !this.engine;
  }

  async clearDownloadedModels() {
    if (this.isModelLoading()) {
      this.storageSummary.textContent = 'The model is still loading. You can clear it once it has loaded.';
      return;
    }
    const sure = confirm(
      'Delete the AI models saved in this browser? The next question will download the model again (about 1 GB).'
    );
    if (!sure) return;
    this.storageClearBtn.disabled = true;
    this.storageSummary.textContent = 'Deleting...';
    try {
      // Stop the running model first, so nothing holds the files open.
      if (this.engine && this.engine.unload) await this.engine.unload().catch(() => {});
      if (this.worker) this.worker.terminate();
      this.engine = null;
      this.enginePromise = null;
      this.worker = null;
      this.loadAttempt++;
      const webllm = await import(WEBLLM_URL);
      await removeUnusedModelFiles(webllm, [], 'cache');
      await deleteSlowModeFiles();
      localStorage.removeItem(SKIP_KEY);
      this.setStatus('Runs in your browser', null);
      this.storageSummary.textContent = 'Deleted. No AI models are saved in this browser.';
      this.showToast('Done', 'Downloaded models deleted', 'success');
    } catch (err) {
      this.storageSummary.textContent = "Couldn't delete everything. Please try again.";
      console.warn(err);
    }
  }

  setStatus(text, progress) {
    if (this.modelStatus) this.modelStatus.textContent = text;
    if (!this.progressBar) return;
    // progress: null hides the bar, -1 shows a moving bar while waiting
    // for the first numbers, and 0 to 1 fills it.
    if (progress === null || progress === undefined) {
      this.progressBar.classList.remove('visible', 'indeterminate');
    } else if (progress < 0) {
      this.progressBar.classList.add('visible', 'indeterminate');
      this.progressFill.style.width = '';
    } else {
      this.progressBar.classList.add('visible');
      this.progressBar.classList.remove('indeterminate');
      this.progressFill.style.width = `${Math.round(progress * 100)}%`;
    }
    const typingLabel = this.messages.querySelector('.typing .typing-indicator span');
    if (typingLabel && progress !== null && progress !== undefined) {
      typingLabel.textContent = text;
    }
  }

  showMessagesContainer() {
    this.welcomeSection.classList.add('hidden');
    this.messagesContainer.classList.add('visible');
  }

  addMessage(text, sender) {
    const messageElement = document.createElement('div');
    messageElement.className = `message ${sender}`;
    
    const avatar = document.createElement('div');
    avatar.className = 'message-avatar';
    avatar.innerHTML = sender === 'user' ? '<i class="fas fa-user"></i>' : '<i class="fas fa-robot"></i>';
    
    const content = document.createElement('div');
    content.className = 'message-content';
    
    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    bubble.textContent = text;
    
    const time = document.createElement('div');
    time.className = 'message-time';
    time.textContent = this.formatTime(new Date());
    
    content.appendChild(bubble);
    content.appendChild(time);
    // On phones the time is hidden until the message is tapped.
    bubble.addEventListener('click', (event) => {
      if (event.target.closest('a')) return;
      messageElement.classList.toggle('show-time');
    });
    messageElement.appendChild(avatar);
    messageElement.appendChild(content);
    
    this.messages.appendChild(messageElement);
    // A new message lets go of the last answer's place.
    this.answerOnTop = null;
    this.scrollToBottom();
    
    // Store message in history
    this.messageHistory.push({ text, sender, timestamp: new Date() });
    return bubble;
  }

  // Let go of the question that's waiting for the model, for a newer one.
  // Whether answers come from the small 0.8B model: on DuckDuckGo and other
  // in-app browsers, in slow mode, or once the 0.8B is what loaded.
  usesSmallModel() {
    if (this.model) return this.model !== MODELS.large;
    return IN_APP_BROWSER || FORCE_SLOW_MODE || this.noGpu === true;
  }

  // The lookup with an answer to show right away, or null. The small model
  // garbles what it reads (asked why the Civil War started, it had the Union
  // fighting to keep slavery), so with it, any question the lookups found
  // facts for is answered with those facts as they are.
  instantAnswer(lookup) {
    if (!lookup) return null;
    if (lookup.quickAnswer) return lookup;
    if (lookup.readyAnswer && this.usesSmallModel()) return { ...lookup, quickAnswer: lookup.readyAnswer };
    return null;
  }

  showQuickAnswer(message, lookup) {
    const bubble = this.addMessage('', 'bot');
    bubble.innerHTML = renderMarkdown(lookup.quickAnswer);
    this.addSources(bubble, lookup.sources, lookup.calculation);
    this.keepAnswerStartInView(bubble);
    this.chatHistory.push(
      { role: 'user', content: message },
      { role: 'assistant', content: lookup.quickAnswer }
    );
    this.remember({
      sender: 'bot',
      text: lookup.quickAnswer,
      markdown: true,
      sources: lookup.sources,
      calculation: lookup.calculation,
    });
    // While the AI model is still downloading or loading, offer a few more
    // questions that are answered right away.
    if (!this.engine) this.suggestMore(bubble);
  }

  // Instant questions to offer, up to count: ones not asked yet in this
  // conversation, and among those, ones not offered yet before ones already
  // offered, so each row brings new questions.
  unaskedTips(count) {
    const asked = new Set(
      this.transcript.filter((entry) => entry.sender === 'user').map((entry) => String(entry.text).trim().toLowerCase())
    );
    if (!this.offeredTips) this.offeredTips = new Set();
    const unasked = WAIT_TIPS.filter((question) => !asked.has(question.toLowerCase()));
    const fresh = unasked.filter((question) => !this.offeredTips.has(question));
    const picked = [...fresh, ...unasked.filter((question) => this.offeredTips.has(question))].slice(0, count);
    picked.forEach((question) => this.offeredTips.add(question));
    return picked;
  }

  // Take the rows of instant questions away, once the model is ready or when
  // a new row replaces them.
  clearMoreTips() {
    this.messages.querySelectorAll('.more-tips').forEach((row) => row.remove());
  }

  tipButtons(questions) {
    const list = document.createElement('div');
    list.className = 'wait-tips';
    for (const question of questions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'wait-tip';
      button.textContent = question;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        this.messageInput.value = question;
        this.handleInputChange();
        this.handleSendMessage();
      });
      list.appendChild(button);
    }
    return list;
  }

  // A row of instant questions under an instant answer. Only the newest row
  // stays, so the conversation doesn't fill up with them.
  suggestMore(bubble) {
    this.clearMoreTips();
    const questions = this.unaskedTips(3);
    if (!questions.length) return;
    const row = document.createElement('div');
    row.className = 'more-tips';
    const label = document.createElement('div');
    label.className = 'more-tips-label';
    label.textContent = 'While the AI model gets ready, these are answered right away too:';
    row.append(label, this.tipButtons(questions));
    const content = bubble.parentElement;
    content.insertBefore(row, content.querySelector('.message-time'));
    this.keepTypingIndicatorLast();
  }

  // Keep "Getting the AI ready..." under the newest message.
  keepTypingIndicatorLast() {
    const typing = this.messages.querySelector('.typing');
    if (typing) this.messages.appendChild(typing);
    this.scrollToBottom();
  }

  // While the model downloads for the first time, offer questions that are
  // answered right away. Shown once per visit.
  showWaitTips() {
    if (this.shownWaitTips) return;
    this.shownWaitTips = true;
    const bubble = this.addMessage(
      this.downloading
        ? 'The AI model is downloading for the first time, so that answer will take a few minutes. These are answered right away while you wait:'
        : 'The AI model is still starting up, so that answer will take a moment. These are answered right away while you wait:',
      'bot'
    );
    bubble.appendChild(this.tipButtons(this.unaskedTips(4)));
    this.keepTypingIndicatorLast();
  }

  stopWaiting() {
    this.sendId = (this.sendId || 0) + 1;
    this.hideTypingIndicator();
    this.addMessage(
      "I stopped waiting on that question so I could answer your new one. The AI model is still loading, so you can ask it again in a moment.",
      'bot'
    );
  }

  showTypingIndicator() {
    this.isTyping = true;
    this.waitingForModel = true;
    this.sendBtn.disabled = true;
    
    const typingElement = document.createElement('div');
    typingElement.className = 'message bot typing';
    typingElement.innerHTML = `
      <div class="message-avatar">
        <i class="fas fa-robot"></i>
      </div>
      <div class="message-content">
        <div class="typing-indicator">
          <div class="typing-dots">
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
          </div>
          <span>${this.engine ? (this.engine.cpu ? 'AI is thinking (slow mode)...' : 'AI is thinking...') : 'Getting the AI ready...'}</span>
        </div>
      </div>
    `;
    
    this.messages.appendChild(typingElement);
    this.scrollToBottom();
  }

  hideTypingIndicator() {
    this.isTyping = false;
    this.waitingForModel = false;
    this.handleInputChange();
    
    const typingElement = this.messages.querySelector('.typing');
    if (typingElement) {
      typingElement.remove();
    }
  }

  // Scroll to the newest message, but never past the start of the latest
  // answer: a long answer then starts at the top of the chat, so it can be
  // read from its first line without scrolling back up. A short one still
  // sits at the bottom, under its question.
  scrollToBottom() {
    setTimeout(() => {
      const container = this.messagesContainer;
      let target = container.scrollHeight;
      const answer = this.answerOnTop;
      if (answer && answer.isConnected) {
        const answerTop =
          answer.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
        target = Math.min(target, Math.max(0, answerTop - 8));
      }
      container.scrollTop = target;
    }, 100);
  }

  // Keep this answer's start in view as more is added under it.
  keepAnswerStartInView(bubble) {
    this.answerOnTop = bubble.closest('.message');
    this.scrollToBottom();
  }

  formatTime(date) {
    return date.toLocaleTimeString([], { 
      hour: '2-digit', 
      minute: '2-digit',
      hour12: true 
    });
  }

  toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme');
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    this.setTheme(newTheme);
  }

  setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.setAttribute('content', theme === 'dark' ? '#0f172a' : '#ffffff');
    localStorage.setItem('chatbot-theme', theme);
    
    const icon = this.themeToggle.querySelector('i');
    if (theme === 'dark') {
      icon.className = 'fas fa-sun';
      this.themeToggle.title = 'Switch to light mode';
    } else {
      icon.className = 'fas fa-moon';
      this.themeToggle.title = 'Switch to dark mode';
    }
  }

  clearConversation() {
    if (this.messageHistory.length === 0) {
      this.showToast('Info', 'No conversation to clear', 'warning');
      return;
    }

    // Show confirmation
    if (confirm('Are you sure you want to clear the conversation?')) {
      this.messages.innerHTML = '';
      this.messageHistory = [];
      this.chatHistory = [];
      // A follow-up after clearing starts fresh.
      this.lastLookupQuestion = null;
      this.forgetConversation();
      this.messagesContainer.classList.remove('visible');
      this.welcomeSection.classList.remove('hidden');
    }
  }

  showToast(title, message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    
    const iconMap = {
      success: 'fas fa-check-circle',
      error: 'fas fa-exclamation-circle',
      warning: 'fas fa-exclamation-triangle',
      info: 'fas fa-info-circle'
    };
    
    toast.innerHTML = `
      <div class="toast-icon">
        <i class="${iconMap[type]}"></i>
      </div>
      <div class="toast-content">
        <div class="toast-title">${title}</div>
        <div class="toast-message">${message}</div>
      </div>
    `;
    
    this.toastContainer.appendChild(toast);
    
    // Trigger animation
    setTimeout(() => toast.classList.add('visible'), 100);
    
    // Auto remove after 4 seconds
    setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  showLoadingOverlay() {
    this.loadingOverlay.classList.add('visible');
  }

  hideLoadingOverlay() {
    this.loadingOverlay.classList.remove('visible');
  }
}

// Initialize the chatbot when the page loads
document.addEventListener('DOMContentLoaded', () => {
  new ChatBot();
});

// Add some utility functions for enhanced UX
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    // Focus input when user returns to tab
    const messageInput = document.getElementById('messageInput');
    if (messageInput && !messageInput.disabled) {
      messageInput.focus();
    }
  }
});

// Handle online/offline status
window.addEventListener('online', () => {
  document.body.classList.remove('offline');
});

window.addEventListener('offline', () => {
  document.body.classList.add('offline');
});

// Add keyboard shortcuts
document.addEventListener('keydown', (e) => {
  // Ctrl/Cmd + K to focus input
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
    e.preventDefault();
    const messageInput = document.getElementById('messageInput');
    if (messageInput) {
      messageInput.focus();
    }
  }
  
  // Escape to clear input
  if (e.key === 'Escape') {
    const messageInput = document.getElementById('messageInput');
    if (messageInput && document.activeElement === messageInput) {
      messageInput.value = '';
      messageInput.dispatchEvent(new Event('input'));
    }
  }
});
