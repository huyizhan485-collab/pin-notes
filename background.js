"use strict";
importScripts("pin.js", "media.js");

const DEFAULT_CATEGORIES = ["亚马逊主图", "A+ 页面", "场景图", "小红书封面", "TikTok 封面"];
const MENU = "record-pin";
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => chrome.contextMenus.create({
    id: MENU, title: "记录这张 Pin", contexts: ["link", "image"],
    documentUrlPatterns: PIN_DOMAINS.map(d => "https://*." + d + "/*")
  }));
});
function broadcast() {
  return chrome.runtime.sendMessage({type: "stateChanged"}).catch(() => {});
}
async function openPanel(tab) {
  try { await chrome.sidePanel.open({windowId: tab.windowId}); }
  catch { await chrome.tabs.create({url: chrome.runtime.getURL("panel.html")}); }
}
let captureSequence = 0;
async function capture(tab, info = {}) {
  const sequence = ++captureSequence;
  const opening = openPanel(tab);
  let draft = null;
  const {linkUrl: link = "", srcUrl: src = ""} = info;
  const page = info.pageUrl || tab.url || "";
  let supported = false;
  try {
    const pageHost = new URL(page).hostname;
    supported = PIN_DOMAINS.some(d => pageHost === d || pageHost.endsWith("." + d));
  } catch {}
  if (supported) {
    const selectedDetail = !link && !src ? pinIdFrom(page) : "";
    const readSelection = async () => {
      const [result] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: readPinInPage,
        args: [{link, src, domains: PIN_DOMAINS}]});
      const found = result?.result;
      return selectedDetail && found?.pinId !== selectedDetail ? null : found;
    };
    try {
      draft = await readSelection();
      if (selectedDetail && !draft?.imageUrl && sequence === captureSequence) {
        // Client-side navigation can update the address before the Pin metadata.
        await new Promise(resolve => setTimeout(resolve, 450));
        draft = await readSelection();
      }
    } catch {}
    if (!draft) {
      const id = pinIdFrom(link || (!src && page));
      if (id) draft = {pinId: id, url: "https://www.pinterest.com/pin/" + id + "/", title: "", imageUrl: imageAddress(src)};
    }
    if (draft) {
      draft.imageUrl = imageAddress(draft.imageUrl);
      draft.title = (draft.title || "").slice(0, 500);
      draft.captureKey = crypto.randomUUID();
    }
  }
  if (sequence === captureSequence) {
    const captureError = supported && !draft ? "未能识别这张 Pin。请打开它的详情页，再点工具栏里的图记图标。" : "";
    await chrome.storage.session.set({draft, captureError});
    await broadcast();
  }
  await opening;
}
chrome.action.onClicked.addListener(tab => capture(tab).catch(console.error));
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU && tab) capture(tab, info).catch(console.error);
});

let writes = Promise.resolve();
function editEntries(edit) {
  const job = writes.then(async () => {
    const {entries = []} = await chrome.storage.local.get("entries");
    await edit(entries);
    await chrome.storage.local.set({entries});
  });
  writes = job.catch(() => {});
  return job;
}
async function getState() {
  const [{entries = []}, {draft = null, captureError = ""}] = await Promise.all([
    chrome.storage.local.get("entries"), chrome.storage.session.get(["draft", "captureError"])
  ]);
  const categories = [...new Set([...DEFAULT_CATEGORIES, ...entries.map(e => e.category)])];
  return {draft, entries: entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), categories, captureError};
}
async function saveEntry(input) {
  const {pinId} = input;
  if (typeof pinId !== "string" || pinId !== pinIdFrom(input.url) || !/^\d+$/.test(pinId)) throw new Error("请重新选择 Pin");
  const category = String(input.category || "").trim();
  const note = String(input.note || "").trim();
  if (!category || !note) throw new Error("请选择用途，并写一句喜欢的理由");
  if (category.length > 120 || note.length > 10000) throw new Error("用途最多 120 字，理由最多 10000 字");
  let saved;
  await editEntries(entries => {
    const index = entries.findIndex(item => item.pinId === pinId);
    const old = entries[index];
    const imageUrl = imageAddress(input.imageUrl) || old?.imageUrl || "";
    const title = String(input.title || old?.title || "").slice(0, 500);
    if (old && old.category === category && old.note === note && old.imageUrl === imageUrl && old.title === title) { saved = old; return; }
    const now = new Date(Math.max(Date.now(), old ? Date.parse(old.updatedAt) + 1 : 0)).toISOString();
    saved = {pinId, url: "https://www.pinterest.com/pin/" + pinId + "/", title, imageUrl, category, note,
      createdAt: old?.createdAt || now, updatedAt: now, exportedAt: null};
    if (index === -1) entries.push(saved); else entries[index] = saved;
  });
  if (saved.imageUrl) acquireImage(saved).catch(() => {});
  await broadcast();
  return {};
}
async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({contextTypes: ["OFFSCREEN_DOCUMENT"]});
  if (!contexts.length) await chrome.offscreen.createDocument({url: "archive.html", reasons: ["BLOBS"],
    justification: "在本机把图片、批注和九宫格写入 ZIP 下载文件"});
}
function waitDownload(id) {
  return new Promise((resolve, reject) => {
    function finish(state) {
      if (state !== "complete" && state !== "interrupted") return;
      chrome.downloads.onChanged.removeListener(onChange);
      if (state === "complete") resolve(); else reject(new Error("下载已取消或中断，记录仍可重新导出"));
    }
    function onChange(change) { if (change.id === id) finish(change.state?.current); }
    chrome.downloads.onChanged.addListener(onChange);
    chrome.downloads.search({id}).then(([item]) => finish(item?.state)).catch(() => {});
  });
}
let exporting = false;
async function exportEntries(scope) {
  if (exporting) throw new Error("正在导出一批记录");
  exporting = true;
  let objectUrl;
  try {
    const {entries = []} = await chrome.storage.local.get("entries");
    const batch = entries.filter(e => scope === "all" || !e.exportedAt);
    if (!batch.length) return {count: 0, imageCount: 0, missingCount: 0};
    await ensureOffscreen();
    const bundle = await chrome.runtime.sendMessage({target: "archive", type: "build", entries: batch});
    if (!bundle?.ok) throw new Error(bundle?.error || "未能生成 ZIP");
    objectUrl = bundle.url;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const id = await chrome.downloads.download({url: objectUrl, filename: "Pin图记-" + stamp + ".zip", saveAs: false});
    await waitDownload(id);
    const complete = new Map(bundle.completed.map(item => [item.pinId, item.updatedAt]));
    await editEntries(items => {
      for (const item of items) if (complete.get(item.pinId) === item.updatedAt) item.exportedAt = new Date().toISOString();
    });
    await broadcast();
    return {count: batch.length, imageCount: complete.size, missingCount: batch.length - complete.size};
  } finally {
    if (objectUrl) await chrome.runtime.sendMessage({target: "archive", type: "release", url: objectUrl}).catch(() => {});
    exporting = false;
  }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message.target) return;
  let task;
  if (message.type === "getState") task = getState();
  else if (message.type === "saveEntry") task = saveEntry(message);
  else if (message.type === "exportEntries") task = exportEntries(message.scope);
  else return;
  task.then(value => respond({ok: true, ...value}), error => respond({ok: false, error: error.message}));
  return true;
});
