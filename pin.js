"use strict";

const PIN_DOMAINS = ["pinterest.com", "pinterest.ca", "pinterest.co.uk", "pinterest.com.au",
  "pinterest.de", "pinterest.fr", "pinterest.it", "pinterest.es", "pinterest.pt", "pinterest.jp",
  "pinterest.co.kr", "pinterest.com.mx", "pinterest.ch", "pinterest.at", "pinterest.dk",
  "pinterest.se", "pinterest.nz", "pinterest.ie", "pinterest.ph", "pinterest.cl"];
function pinIdFrom(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !PIN_DOMAINS.some(d => parsed.hostname === d || parsed.hostname.endsWith("." + d))) return "";
    return parsed.pathname.match(/^\/pin\/(?:[^/]+--)?(\d+)(?:\/|$)/)?.[1] || "";
  } catch { return ""; }
}
function imageAddress(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "i.pinimg.com" && !parsed.username && !parsed.password && !parsed.port ? parsed.href : "";
  } catch { return ""; }
}

// Injected by scripting.executeScript only after the user chooses the action.
function readPinInPage({link, src, domains}) {
  function getId(value) {
    if (!value) return "";
    try {
      const url = new URL(value, location.href);
      if (url.protocol !== "https:" || !domains.some(d => url.hostname === d || url.hostname.endsWith("." + d))) return "";
      return url.pathname.match(/^\/pin\/(?:[^/]+--)?(\d+)(?:\/|$)/)?.[1] || "";
    } catch { return ""; }
  }
  function highest(img) {
    if (!img) return "";
    const options = (img.srcset || "").split(",").map(part => part.trim().split(/\s+/))
      .filter(([u]) => u.startsWith("https://i.pinimg.com/"))
      .sort((a, b) => (parseFloat(b[1]) || 1) - (parseFloat(a[1]) || 1));
    return options[0]?.[0] || img.currentSrc || img.src || "";
  }
  function owner(img) {
    const direct = img.closest("a[href]");
    if (direct && getId(direct.href)) return getId(direct.href);
    const card = img.closest('[data-test-id="pin"],[data-grid-item]');
    const ids = new Set(Array.from(card?.querySelectorAll('a[href*="/pin/"]') || [], a => getId(a.href)).filter(Boolean));
    return ids.size === 1 ? [...ids][0] : "";
  }
  const meta = key => document.querySelector('meta[property="og:' + key + '"],meta[name="og:' + key + '"]')?.content || "";
  const pageId = getId(location.href);
  const metaId = getId(meta("url") || document.querySelector('link[rel="canonical"]')?.href || "");
  const inDetail = !!pageId && pageId === metaId;
  const linkId = link ? getId(link) : "";
  const hits = src ? Array.from(document.images).filter(i => i.currentSrc === src || i.src === src) : [];
  const hitOwners = new Set(hits.map(owner).filter(Boolean));
  const clickedDetail = inDetail && (meta("image") === src || hits.some(i => i.closest('[data-test-id="closeup-image"]')));
  const pinId = linkId || (src ? (hitOwners.size === 1 ? [...hitOwners][0] : clickedDetail ? pageId : "") : pageId);
  if (!pinId || (link && !linkId && !src)) return null;
  const ownDetail = pinId === pageId && inDetail;
  const targetImg = hits.find(i => owner(i) === pinId)
    || Array.from(document.querySelectorAll('a[href*="/pin/"]')).filter(a => getId(a.href) === pinId)
      .map(a => a.querySelector("img")).find(Boolean);
  const imgAddr = ownDetail && meta("image") ? meta("image") : highest(targetImg) || src || "";
  return {pinId, url: "https://www.pinterest.com/pin/" + pinId + "/",
    imageUrl: imgAddr, title: (ownDetail && meta("title")) || targetImg?.alt || ""};
}
