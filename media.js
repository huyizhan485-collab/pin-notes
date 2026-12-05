"use strict";
let mediaDatabase;
function getMediaDatabase() {
  if (!mediaDatabase) mediaDatabase = new Promise((resolve, reject) => {
    const request = indexedDB.open("pin-notes-media", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("images", {keyPath: "pinId"});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { mediaDatabase = null; reject(request.error); };
  });
  return mediaDatabase;
}
async function mediaOp(mode, operation) {
  const db = await getMediaDatabase();
  return new Promise((resolve, reject) => {
    const txn = db.transaction("images", mode);
    const request = operation(txn.objectStore("images"));
    txn.oncomplete = () => resolve(request.result);
    txn.onabort = txn.onerror = () => reject(txn.error || new Error("图片缓存不可用"));
  });
}
async function imageFormat(blob) {
  const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const s = String.fromCharCode(...bytes);
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpg";
  if (s.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (/^GIF8[79]a/.test(s)) return "gif";
  if (s.startsWith("RIFF") && s.slice(8, 12) === "WEBP") return "webp";
  if (s.slice(4, 8) === "ftyp" && /avif|avis/.test(s.slice(8))) return "avif";
  return "";
}
const mediaRequests = new Map();
async function acquireImage(entry) {
  const url = imageAddress(entry.imageUrl);
  if (!url) throw new Error("这张 Pin 缺少可保存的图片地址");
  const key = entry.pinId + "/" + url;
  if (mediaRequests.has(key)) return mediaRequests.get(key);
  const request = (async () => {
    const stored = await mediaOp("readonly", store => store.get(entry.pinId)).catch(() => null);
    if (stored?.url === url) return stored;
    const response = await fetch(url, {credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error("图片请求失败（HTTP " + response.status + "）");
    const blob = await response.blob();
    const ext = await imageFormat(blob);
    if (!ext) throw new Error("图片格式无法识别");
    const result = {pinId: entry.pinId, url, blob, ext};
    await mediaOp("readwrite", store => store.put(result)).catch(() => {});
    return result;
  })();
  mediaRequests.set(key, request);
  try { return await request; } finally { mediaRequests.delete(key); }
}
