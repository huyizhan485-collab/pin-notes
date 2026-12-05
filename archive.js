"use strict";
function makeFolder(category, used) {
  let base = category.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().replace(/[. ]+$/g, "").slice(0, 64).trimEnd().replace(/[.]+$/g, "") || "分类";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base) || base.toLowerCase() === "索引.json") base = "_" + base;
  let name = base;
  let i = 2;
  while (used.has(name.toLowerCase())) name = base + "-" + i++;
  used.add(name.toLowerCase());
  return name;
}
const pad = n => String(n).padStart(2, "0");
async function makeSheet(slots) {
  const cellW = 340, cellH = 280, inset = 10, labelH = 28;
  const canvas = new OffscreenCanvas(cellW * Math.min(3, slots.length), cellH * Math.ceil(slots.length / 3));
  const ctx = canvas.getContext("2d", {alpha: false});
  ctx.fillStyle = "#eeeae3";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const [i, slot] of slots.entries()) {
    const x = (i % 3) * cellW, y = Math.floor(i / 3) * cellH, w = cellW - 2 * inset, h = cellH - 2 * inset - labelH;
    ctx.fillStyle = "#fff";
    ctx.fillRect(x + inset, y + inset, w, h);
    let bitmap;
    if (slot.blob) {
      try {
        bitmap = await createImageBitmap(slot.blob);
        const scale = Math.min(w / bitmap.width, h / bitmap.height);
        const dw = bitmap.width * scale, dh = bitmap.height * scale;
        ctx.drawImage(bitmap, x + inset + (w - dw) / 2, y + inset + (h - dh) / 2, dw, dh);
      } catch {} finally { bitmap?.close(); }
    }
    if (!bitmap) {
      ctx.fillStyle = "#62594e"; ctx.font = "16px sans-serif";
      ctx.fillText(slot.blob ? "请查看单图" : "缺图", x + inset * 2, y + h / 2);
    }
    ctx.fillStyle = "#332e2a"; ctx.font = "16px sans-serif";
    ctx.fillText(slot.code + "   Pin " + slot.pinId, x + inset, y + cellH - inset);
  }
  return canvas.convertToBlob({type: "image/jpeg", quality: 0.86});
}
async function buildArchive(entries) {
  const zip = new ZipWriter();
  const groups = new Map(), usedFolders = new Set(), records = [], completed = [];
  for (const entry of entries) {
    if (!groups.has(entry.category)) groups.set(entry.category, []);
    groups.get(entry.category).push(entry);
  }
  for (const [category, rows] of groups) {
    const folder = makeFolder(category, usedFolders);
    const notes = [category, ""];
    let slots = [];
    for (const [index, entry] of rows.entries()) {
      const code = pad(index + 1), stem = code + "-" + entry.pinId;
      let media, missing = "";
      try { media = await acquireImage(entry); } catch (error) { missing = String(error.message || error); }
      const imageFile = media ? folder + "/" + stem + "." + media.ext : null;
      if (media) {
        await zip.add(imageFile, media.blob);
        completed.push({pinId: entry.pinId, updatedAt: entry.updatedAt});
      }
      const sheet = folder + "/九宫格-" + pad(Math.floor(index / 9) + 1) + ".jpg";
      const noteFile = folder + "/" + stem + ".txt";
      const lines = [code + "  " + (entry.title || "Pin " + entry.pinId), "用途　" + category,
        "喜欢的理由　" + entry.note, "来源　" + entry.url, "图片　" + (imageFile || "未收录 · " + missing)];
      await zip.add(noteFile, lines.join("\r\n") + "\r\n");
      notes.push(code + "  " + entry.note + (media ? "" : "  [缺图]"), "    " + entry.url, "");
      records.push({...entry, code, imageFile, noteFile, sheet, imageError: missing || null});
      slots.push({code, pinId: entry.pinId, blob: media?.blob});
      if (slots.length === 9 || index === rows.length - 1) {
        await zip.add(sheet, await makeSheet(slots));
        slots = [];
      }
    }
    await zip.add(folder + "/对照表.txt", notes.join("\r\n"));
  }
  await zip.add("索引.json", JSON.stringify({version: 1, exportedAt: new Date().toISOString(), entries: records}, null, 2));
  return {url: URL.createObjectURL(zip.finish()), completed};
}
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.target !== "archive" || sender.id !== chrome.runtime.id) return;
  if (msg.type === "release") { URL.revokeObjectURL(msg.url); respond({ok: true}); return; }
  if (msg.type !== "build") return;
  buildArchive(msg.entries).then(result => respond({ok: true, ...result}), error => respond({ok: false, error: error.message}));
  return true;
});
