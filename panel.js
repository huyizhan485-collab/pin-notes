'use strict';
const $ = id => document.getElementById(id);
const forms = new Map();
let entries = new Map(), categories = [], draft = null, selected = '', seen = '', incoming = null;
let saving = false, exporting = false, version = 0, ready = false;
const txt = v => typeof v === 'string' ? v : '';
const fields = p => ({category: txt(p?.category), note: txt(p?.note)});
const differs = (a,b) => a.note !== b.note || a.category !== b.category;
const dirty = f => f && differs(f, f.base);
const pinName = p => txt(p?.title).trim() || ('Pin ' + p.pinId);
const pending = e => !e.exportedAt || (Date.parse(e.exportedAt) < Date.parse(e.updatedAt));
const key = p => p ? String(p.captureKey || p.pinId) : '';
function feedback(message, error = false) {
  $('feedback').textContent = message;
  $('feedback').hidden = !message;
  $('feedback').classList.toggle('error', error);
}
async function request(type, payload = {}) {
  const reply = await chrome.runtime.sendMessage({type, ...payload});
  if (!reply?.ok) throw new Error(reply?.error || '扩展未能完成操作，请重试。');
  return reply;
}
function source(id) {
  const stored = entries.get(id), capture = draft?.pinId === id && draft;
  const p = capture || stored || forms.get(id)?.pin;
  if (!p) return null;
  return {pinId:id, url:p.url || stored?.url || '', title:p.title || stored?.title || '', imageUrl:p.imageUrl || stored?.imageUrl || ''};
}
function pinLink(pin) {
  // Derive a public link from the numeric ID; never navigate to a stored arbitrary URL.
  return /^\d+$/.test(pin.pinId) ? 'https://www.pinterest.com/pin/' + pin.pinId + '/' : '';
}
let displayedPreview = null;
function renderPreview(pin) {
  let url = '';
  try {
    const candidate = new URL(pin?.imageUrl);
    if (candidate.origin === 'https://i.pinimg.com' && !candidate.username && !candidate.password) url = candidate.href;
  } catch { /* The Pin can still be annotated without an image address. */ }
  const token = JSON.stringify([pin?.pinId || '',url,pin && draft?.pinId === pin.pinId ? key(draft) : '']);
  if (token === displayedPreview) return;
  displayedPreview = token;
  const box = $('preview'), hint = $('image-hint');
  box.hidden = true; box.replaceChildren();
  hint.hidden = Boolean(url) || !pin;
  hint.textContent = '尚未取得图片地址。可先记下理由，再打开这张 Pin 的详情页，点击扩展图标重新选取并保存，以补上图片。';
  if (!url) return;
  const img = document.createElement('img');
  img.alt = '当前 Pin 的缩略图'; img.referrerPolicy = 'no-referrer'; img.decoding = 'async';
  img.addEventListener('load', () => { if (box.firstChild === img) box.hidden = false; });
  img.addEventListener('error', () => {
    if (box.firstChild !== img) return;
    box.hidden = true; box.replaceChildren();
    hint.textContent = '缩略图未能载入，可点「查看原始 Pin」核对图片。'; hint.hidden = false;
  });
  box.appendChild(img); img.src = url;
}
function stash() {
  try {
    const kept = Array.from(forms).filter(([,f]) => dirty(f));
    sessionStorage.setItem('pin-notes:forms', JSON.stringify({kept,selected,seen}));
  } catch { /* In-memory edits are still retained. */ }
}
try {
  const cache = JSON.parse(sessionStorage.getItem('pin-notes:forms') || '{}');
  for (const [id, f] of cache.kept || []) {
    if (typeof id === 'string' && f?.pin?.pinId === id && f?.base) forms.set(id, f);
  }
  selected = txt(cache.selected); seen = txt(cache.seen);
} catch { /* A fresh view can initialize from the background. */ }
function prepare(id) {
  const pin = source(id);
  if (!pin) return null;
  const saved = fields(entries.get(id));
  let f = forms.get(id);
  if (!f || !dirty(f)) {
    f = {pin, ...saved, base:saved, conflict:false};
    forms.set(id, f);
  } else {
    f.pin = pin;
    f.conflict = differs(f.base, saved);
  }
  return f;
}
function selectPin(id, focus = false) {
  if (!id || !prepare(id)) return;
  selected = id;
  if (incoming?.pinId === id) incoming = null;
  render(); stash();
  if (focus) $('category').focus();
}
function renderIndicators() {
  const f = forms.get(selected);
  $('edit-state').textContent = !f ? '等待选取' : dirty(f) ? '未保存' : entries.has(selected) ? '已保存' : '新手记';
  $('conflict').hidden = !f?.conflict;
  $('save').textContent = saving ? '正在保存…' : f?.conflict ? '用当前内容更新手记' : '保存手记';
  $('save').disabled = saving;
  for (const button of $('category-picks').children) button.setAttribute('aria-pressed', String(button.textContent === f?.category));
}
function render() {
  const f = prepare(selected);
  $('empty').hidden = Boolean(f); $('form').hidden = !f;
  renderPreview(f?.pin);
  if (f) {
    const pin = f.pin, url = pinLink(pin);
    $('pin-id').textContent = pin.pinId; $('pin-title').textContent = pinName(pin);
    $('source-link').hidden = !url;
    if (url) $('source-link').href = url; else $('source-link').removeAttribute('href');
    if ($('category').value !== f.category) $('category').value = f.category;
    if ($('note').value !== f.note) $('note').value = f.note;
  }
  $('category').disabled = saving; $('note').disabled = saving;
  $('incoming').hidden = !incoming;
  if (incoming) $('incoming-label').textContent = '刚选取了「' + pinName(incoming) + '」。切换后，当前未保存的文字仍会保留在这个面板。';
  $('switch').disabled = saving; $('reload-saved').disabled = saving;
  const choices = categories.filter(s => typeof s === 'string' && s);
  const opts = choices.map(s => new Option(s,s));
  $('category-options').replaceChildren(...opts);
  $('category-picks').replaceChildren(...choices.slice(0,5).map(s => {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = s; button.disabled = saving;
    button.addEventListener('click', () => { $('category').value = s; edit(); });
    return button;
  }));
  const list = [...entries.values()].sort((a,b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const unfinished = [...forms].filter(([id,record]) => !entries.has(id) && dirty(record));
  const options = [new Option(list.length || unfinished.length ? '选择要查看或编辑的手记…' : '还没有已保存的手记', '')];
  for (const [id,r] of unfinished) options.push(new Option('草稿 · ' + pinName(r.pin), id));
  for (const row of list) options.push(new Option((dirty(forms.get(row.pinId)) ? '有草稿 · ' : '') + (row.category ? row.category + ' / ' : '') + pinName(row), row.pinId));
  $('entries').replaceChildren(...options);
  $('entries').value = options.some(o => o.value === selected) ? selected : '';
  $('entries').disabled = options.length <= 1 || saving;
  const n = list.filter(pending).length;
  $('count').textContent = list.length + ' 条'; $('export-count').textContent = '待导出 ' + n + ' 条';
  $('export-new').disabled = !n || exporting; $('export-all').disabled = !list.length || exporting;
  renderIndicators();
}
function edit() {
  const f = forms.get(selected);
  if (!f || saving) return;
  f.category = $('category').value; f.note = $('note').value;
  // Only update text indicators during typing, to preserve input focus and IME composition.
  renderIndicators(); stash();
}
function apply(data) {
  entries = new Map((data.entries || []).map(e => [e.pinId,e]));
  categories = Array.isArray(data.categories) ? data.categories : [];
  draft = data.draft || null;
  $('capture-hint').textContent = txt(data.captureError);
  $('capture-hint').hidden = !$('capture-hint').textContent;
  if (selected && !source(selected)) selected = '';
  const capture = key(draft);
  if (draft && (!selected || capture !== seen)) {
    if (selected !== draft.pinId && selected && dirty(forms.get(selected))) incoming = draft;
    else { selected = draft.pinId; incoming = null; }
    seen = capture;
  } else if (!ready && draft && selected !== draft.pinId && dirty(forms.get(selected))) {
    incoming = draft;
  } else if (!draft) incoming = null;
  ready = true; render(); stash();
}
async function refresh() {
  const rev = ++version;
  try {
    const data = await request('getState');
    if (rev === version && !saving) apply(data);
  } catch(e) { if (rev === version) feedback('无法读取手记：' + e.message, true); }
}
$('category').addEventListener('input', edit); $('note').addEventListener('input', edit);
$('form').addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229 || event.repeat || saving) return;
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
      (event.target === $('category') || event.target === $('note'))) {
    event.preventDefault(); $('form').requestSubmit();
  }
});
$('entries').addEventListener('change', () => selectPin($('entries').value, true));
$('switch').addEventListener('click', () => { if (incoming) selectPin(incoming.pinId, true); });
$('reload-saved').addEventListener('click', () => {
  if (!window.confirm('用已保存的版本替换当前未保存的文字？')) return;
  forms.delete(selected); selectPin(selected);
});
$('form').addEventListener('submit', async event => {
  event.preventDefault();
  const id = selected, f = forms.get(id);
  if (!f || saving) return;
  const category = f.category.trim();
  if (!category) { $('category').focus(); feedback('请选择或输入分类。', true); return; }
  if (!f.note.trim()) { $('note').focus(); feedback('请写一句喜欢这张 Pin 的理由。', true); return; }
  if (f.conflict && !window.confirm('另一处已经修改这条手记。用当前分类和笔记覆盖已保存版本？')) return;
  const payload = {...f.pin, category, note:f.note.trim()};
  saving = true; ++version; render();
  try {
    await request('saveEntry', payload);
    entries.set(id, {...entries.get(id), ...payload, updatedAt:new Date().toISOString(), exportedAt:null});
    Object.assign(f, fields(payload), {base:fields(payload), conflict:false});
    feedback('已保存「' + pinName(payload) + '」。'); stash();
  } catch(e) { feedback('保存失败：' + e.message, true); }
  finally { saving = false; render(); await refresh(); }
});
async function doExport(scope) {
  if (exporting) return;
  exporting = true; render(); feedback('正在整理压缩包，请稍候…');
  try {
    const result = await request('exportEntries', {scope});
    feedback(result.count ? '已导出 ' + result.count + ' 条手记、' + result.imageCount + ' 张图片。' + (result.missingCount ? '有 ' + result.missingCount + ' 张图片未能打包，请通过原始 Pin 链接查看。' : '') : '没有需要导出的手记。');
  } catch(e) { feedback('导出失败：' + e.message, true); }
  finally { exporting = false; render(); await refresh(); }
}
$('export-new').addEventListener('click', () => doExport('new'));
$('export-all').addEventListener('click', () => doExport('all'));
chrome.runtime.onMessage.addListener(message => { if (message?.type === 'stateChanged') void refresh(); });
void refresh();
