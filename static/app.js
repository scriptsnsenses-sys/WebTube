/* WebTube player — same-origin FastAPI backend.
   Queue engine (YouTube IFrame API, auto-advance), user playlists (localStorage),
   mobile-accessible playlist creation, track list view, recent searches, continue listening. */
const $ = (id) => document.getElementById(id);
const statusEl = $("status"), resultsEl = $("results"), detailEl = $("detail"), homeEl = $("home");
const musicViewEl = $("musicView"), youtubeViewEl = $("youtubeView");
const ytHomeEl = $("ytHome"), ytResultsEl = $("ytResults"), ytWatchEl = $("ytWatch");

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const setStatus = (t) => { statusEl.textContent = t || ""; };
const artistNames = (it) => (it?.artists || []).map((a) => a.name).join(", ");
const ytThumb = (vid) => vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : "";
const normTrack = (t) => ({
  videoId: t.videoId,
  title: t.title || t.videoId,
  sub: artistNames(t) || t.sub || t.author || "",
  duration: t.duration || t.length || "",
});

const SVG_NOTE = `<svg class="art-note" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
const SVG_PLAY = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`;
const SVG_PAUSE = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>`;
const SVG_PLAY_LG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const SVG_DOTS = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/></svg>`;
const SVG_TRASH = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
const SVG_CLOSE = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
const SVG_CLOCK = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>`;

function thumbOf(it) {
  if (!it) return "";
  if (Array.isArray(it.thumbnails) && it.thumbnails.length) return it.thumbnails[it.thumbnails.length - 1].url;
  const th = it.thumbnail;
  if (typeof th === "string") return th;
  if (th && Array.isArray(th.thumbnails) && th.thumbnails.length) return th.thumbnails[th.thumbnails.length - 1].url;
  if (it.videoId) return ytThumb(it.videoId);
  return "";
}
function compactNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value ?? "");
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(n);
}
function viewText(value) {
  if (value === null || value === undefined || value === "") return "";
  const text = String(value);
  if (/^\d+$/.test(text)) return compactNumber(text) + " views";
  if (/^\d+(?:\.\d+)?\s*[KMB]$/i.test(text)) return text + " views";
  return text;
}
function dateText(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
function durationText(video) {
  if (!video) return "";
  if (video.isLive || video.duration === "LIVE") return "LIVE";
  return video.duration || "";
}

async function api(path) {
  const r = await fetch(path);
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return r.json();
}
let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2300);
}

/* ================= navigation active state ================= */
let currentMusicView = "home"; // "home" | "library" | "search" | "detail"
function setActiveNav(which) {
  currentMusicView = which;
  $("homeLink")?.classList.toggle("active", which === "home");
  $("libLink")?.classList.toggle("active", which === "library");
  $("mobHome")?.classList.toggle("active", which === "home");
  $("mobSearch")?.classList.toggle("active", which === "search");
  $("mobLib")?.classList.toggle("active", which === "library");
}

/* ================= queue engine (auto-advance) ================= */
let queue = [];   // [{videoId, title, sub, duration}]
let qIndex = -1;
let ytPlayer = null, ytReady = false, pendingVid = null, pendingMuted = false;
let isPlaying = false;
const musicAudio = $('musicAudio') || new Audio();
let audioMode = false;
let musicPlayingIntent = false;
let wakeLock = null;
let loadSeq = 0;

function loadYTAPI() {
  if (window.YT && window.YT.Player) { ytReady = true; return; }
  if (document.querySelector('script[data-ytapi]')) return;
  const s = document.createElement("script");
  s.dataset.ytapi = "1";
  s.src = "https://www.youtube.com/iframe_api";
  document.head.appendChild(s);
}
window.onYouTubeIframeAPIReady = () => {
  ytReady = true;
  if (pendingVid) { createPlayer(pendingVid, pendingMuted); pendingVid = null; pendingMuted = false; }
  if (pendingEmbed) {
    const pending = pendingEmbed;
    pendingEmbed = null;
    createYtEmbedNow(pending.videoId, pending.onFail, pending.onMeta);
  }
};
function createPlayer(videoId, muted = false) {
  ytPlayer = new window.YT.Player("ytplayer", {
    videoId,
    playerVars: { autoplay: 1, rel: 0, playsinline: 1, mute: muted ? 1 : 0 },
    events: { onStateChange: onPlayerState },
  });
}
function updatePlayPauseBtn() {
  const btn = $("playPauseBtn");
  if (!btn) return;
  btn.innerHTML = isPlaying ? SVG_PAUSE : SVG_PLAY_LG;
  btn.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
  updateActiveTrackRows();
}
function updateActiveTrackRows() {
  const activeVid = queue[qIndex]?.videoId || "";
  document.querySelectorAll(".trow[data-vid]").forEach((row) => {
    const match = Boolean(activeVid && row.dataset.vid === activeVid);
    row.classList.toggle("is-playing", match);
    const veil = row.querySelector(".art-play-veil");
    if (veil) {
      veil.innerHTML = match
        ? `<span class="eq-bars${isPlaying ? "" : " paused"}"><i></i><i></i><i></i></span>`
        : SVG_PLAY;
    }
  });
}
function onPlayerState(e) {
  if (!window.YT) return;
  if (audioMode) return;
  if (e.data === window.YT.PlayerState.PLAYING) {
    isPlaying = true;
    updatePlayPauseBtn();
  } else if (e.data === window.YT.PlayerState.PAUSED) {
    isPlaying = false;
    updatePlayPauseBtn();
  } else if (e.data === window.YT.PlayerState.ENDED) {
    isPlaying = false;
    updatePlayPauseBtn();
    advance();
  }
}

/* ============ official YouTube embed (watch page) ============ */
let ytEmbedPlayer = null, ytEmbedTimer = null, pendingEmbed = null;

function teardownYtEmbed() {
  if (ytEmbedTimer) { clearTimeout(ytEmbedTimer); ytEmbedTimer = null; }
  if (ytEmbedPlayer) {
    try { ytEmbedPlayer.destroy(); } catch { /* ignore */ }
    ytEmbedPlayer = null;
  }
  const mount = $("ytEmbed");
  if (mount && mount.tagName === "IFRAME") mount.remove();
}

function createYtEmbedNow(videoId, onFail, onMeta) {
  const host = $("ytPlayer");
  if (!host) return;
  teardownYtEmbed();
  host.innerHTML = `<div id="ytEmbed"></div>`;
  ytEmbedPlayer = new window.YT.Player("ytEmbed", {
    videoId,
    playerVars: { autoplay: 1, rel: 0, modestbranding: 1, playsinline: 1 },
    events: {
      onReady: (event) => {
        if (ytEmbedTimer) { clearTimeout(ytEmbedTimer); ytEmbedTimer = null; }
        try {
          const data = event.target.getVideoData();
          if (data && onMeta) onMeta(data.title || "", data.author || "");
        } catch { /* ignore */ }
      },
      onError: () => {
        teardownYtEmbed();
        if (onFail) onFail();
      },
    },
  });
  ytEmbedTimer = setTimeout(() => {
    if (!ytEmbedPlayer) { if (onFail) onFail(); return; }
    try { ytEmbedPlayer.getIframe(); } catch { teardownYtEmbed(); if (onFail) onFail(); }
  }, 8000);
}

function startYtEmbed(videoId, onFail, onMeta) {
  if (window.YT && window.YT.Player) { createYtEmbedNow(videoId, onFail, onMeta); return; }
  pendingEmbed = { videoId, onFail, onMeta };
  loadYTAPI();
  if (ytEmbedTimer) clearTimeout(ytEmbedTimer);
  ytEmbedTimer = setTimeout(() => {
    if (pendingEmbed) { pendingEmbed = null; if (onFail) onFail(); }
  }, 8000);
}

async function loadCurrent() {
  const loadId = ++loadSeq;
  const t = queue[qIndex];
  if (!t) return;
  $("nowPlaying").textContent = t.title;
  $("nowSub").textContent = t.sub || "Unknown artist";
  const img = $("ptumb");
  img.style.display = "";
  img.onerror = () => { img.style.display = "none"; };
  img.src = ytThumb(t.videoId);
  isPlaying = true;
  updatePlayPauseBtn();
  renderQueue();
  bindMediaSession(t);
  let resolvedAudio = null;
  try {
    const data = await api(`/yt/streams/${encodeURIComponent(t.videoId)}`);
    if (loadId !== loadSeq) return;
    resolvedAudio = data?.streams?.audio || null;
  } catch { resolvedAudio = null; }
  if (loadId !== loadSeq) return;
  if (resolvedAudio) {
    audioMode = true;
    musicAudio.src = resolvedAudio;
    musicAudio.load();
    musicPlayingIntent = true;
    musicAudio.play().catch(() => { /* ignore */ });
    requestWakeLock();
    if (ytPlayer && ytPlayer.loadVideoById) { try { ytPlayer.loadVideoById(t.videoId); ytPlayer.mute(); } catch { /* ignore */ } }
    else if (ytReady) createPlayer(t.videoId, true);
    else { pendingVid = t.videoId; pendingMuted = true; loadYTAPI(); }
  } else {
    audioMode = false;
    try { musicAudio.pause(); } catch { /* ignore */ }
    musicAudio.removeAttribute("src");
    try { musicAudio.load(); } catch { /* ignore */ }
    if (ytPlayer && ytPlayer.loadVideoById) { try { ytPlayer.loadVideoById(t.videoId); ytPlayer.unMute(); } catch { /* ignore */ } }
    else if (ytReady) createPlayer(t.videoId, false);
    else { pendingVid = t.videoId; pendingMuted = false; loadYTAPI(); }
  }
}

/* keep <audio> playback alive in background on Android/Chrome */
musicAudio.addEventListener("ended", () => { if (queue.length && qIndex >= 0) advance(); });
musicAudio.addEventListener("play", () => {
  isPlaying = true;
  musicPlayingIntent = true;
  updatePlayPauseBtn();
  if (navigator.mediaSession) navigator.mediaSession.playbackState = "playing";
  requestWakeLock();
});
musicAudio.addEventListener("pause", () => {
  isPlaying = false;
  updatePlayPauseBtn();
  if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
});
musicAudio.addEventListener("error", () => {
  if (audioMode) {
    audioMode = false;
    try { musicAudio.pause(); } catch { /* ignore */ }
    musicAudio.removeAttribute("src");
    try { ytPlayer && ytPlayer.unMute && ytPlayer.unMute(); } catch { /* ignore */ }
    try { ytPlayer && ytPlayer.playVideo && ytPlayer.playVideo(); } catch { /* ignore */ }
  }
});

async function requestWakeLock() {
  if (!("wakeLock" in navigator) || wakeLock) return;
  try { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => { wakeLock = null; }); } catch { /* ignore */ }
}
function releaseWakeLock() {
  if (wakeLock) { try { wakeLock.release(); } catch { /* ignore */ } wakeLock = null; }
}

/* lock-screen / background-tab controls (Media Session API) */
let msBound = false;
function bindMediaSession(t) {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title || "Unknown",
      artist: t.sub || "YouTube Music",
      album: "WebTube Music",
      artwork: [{ src: ytThumb(t.videoId), sizes: "480x360", type: "image/jpeg" }],
    });
  } catch { /* ignore */ }
  if (msBound) return;
  msBound = true;
  try {
    navigator.mediaSession.setActionHandler("play", () => { try { if (musicAudio.src) { musicPlayingIntent = true; musicAudio.play(); } else { ytPlayer.playVideo(); } } catch { /* ignore */ } requestWakeLock(); });
    navigator.mediaSession.setActionHandler("pause", () => { try { if (musicAudio.src) musicAudio.pause(); else ytPlayer.pauseVideo(); } catch { /* ignore */ } releaseWakeLock(); });
    navigator.mediaSession.setActionHandler("previoustrack", goBack);
    navigator.mediaSession.setActionHandler("nexttrack", advance);
  } catch { /* ignore */ }
}
function goBack() {
  if (qIndex > 0) { qIndex--; loadCurrent(); }
}
function advance() {
  if (qIndex + 1 < queue.length) {
    qIndex++;
    loadCurrent();
    pushPlayed(queue[qIndex]);
    if (currentMusicView === "home") renderContinue();
  } else {
    setStatus("Queue ended");
  }
}

/* play a track; optionally make it part of a list (auto-advance continues through it) */
function play(videoId, title, sub, list, idx) {
  if (!videoId) return;
  if (Array.isArray(list) && list.length) {
    queue = list.map(normTrack).filter((t) => t.videoId);
    qIndex = Math.max(0, idx || 0);
    if (!queue[qIndex] || queue[qIndex].videoId !== videoId) {
      const found = queue.findIndex((t) => t.videoId === videoId);
      qIndex = found >= 0 ? found : 0;
    }
  } else {
    queue = [normTrack({ videoId, title: title || videoId, sub: sub || "" })];
    qIndex = 0;
  }
  $("player").classList.remove("hidden");
  if (window.innerWidth > 760) $("sheet").classList.remove("hidden");
  $("upnext").dataset.loaded = "";
  loadCurrent();
  showPane("upnext");
  const cur = queue[qIndex];
  if (cur) pushPlayed(cur);
  if (currentMusicView === "home") renderContinue();
}
function playNextTrack(t) {
  t = normTrack(t);
  if (!t.videoId) return;
  if (qIndex < 0) { play(t.videoId, t.title, t.sub); return; }
  queue = queue.filter((x, i) => i === qIndex || x.videoId !== t.videoId);
  queue.splice(qIndex + 1, 0, t);
  renderQueue();
  toast(`Playing next: ${t.title}`);
}
function renderQueue() {
  const box = $("upnext");
  box.dataset.loaded = "1";
  box.innerHTML = queue.length ? queue.map((t, i) => `
    <div class="qitem${i === qIndex ? " current" : ""}" data-i="${i}">
      <img loading="lazy" src="${esc(ytThumb(t.videoId))}" alt="">
      <div><b>${esc(t.title)}</b><span>${esc(t.sub || "Unknown artist")}</span></div>
    </div>`).join("") : "<div class='qitem'>Queue is empty — play something!</div>";
  box.querySelectorAll(".qitem[data-i]").forEach((el) => {
    el.onclick = () => { qIndex = +el.dataset.i; loadCurrent(); };
    el.oncontextmenu = (e) => { e.preventDefault(); openCtx(queue[+el.dataset.i], e.clientX, e.clientY); };
  });
}
async function loadRadio(videoId) {
  try {
    const w = await api(`/watch?videoId=${encodeURIComponent(videoId)}&limit=25`);
    queue = (w.tracks || []).map(normTrack).filter((t) => t.videoId);
    if (!queue.length) throw new Error("Radio returned no tracks");
    qIndex = 0;
    $("player").classList.remove("hidden");
    $("sheet").classList.remove("hidden");
    $("upnext").dataset.loaded = "";
    loadCurrent();
    showPane("upnext");
    pushPlayed(queue[0]);
    if (currentMusicView === "home") renderContinue();
  } catch (e) { setStatus("Queue failed: " + e.message); }
}

function openSheet() { $("sheet").classList.remove("hidden"); }
function showPane(which) {
  $("tabQueue").classList.toggle("active", which === "upnext");
  $("tabLyrics").classList.toggle("active", which === "lyrics");
  $("upnext").classList.toggle("hidden", which !== "upnext");
  $("lyrics").classList.toggle("hidden", which !== "lyrics");
}

$("tabQueue").onclick = () => { showPane("upnext"); renderQueue(); };
$("tabLyrics").onclick = () => { showPane("lyrics"); if (queue[qIndex]) loadLyrics(queue[qIndex].videoId); };
$("watchBtn").onclick = () => { $("sheet").classList.toggle("hidden"); };
$("sheetCloseBtn").onclick = () => { $("sheet").classList.add("hidden"); };
$("playerArtWrap").onclick = () => { $("sheet").classList.toggle("hidden"); };
$("player").querySelector(".p-meta").onclick = () => { $("sheet").classList.toggle("hidden"); };

$("prevBtn").onclick = goBack;
$("nextBtn").onclick = advance;
$("playPauseBtn").onclick = () => {
  if (audioMode && musicAudio.src) {
    if (isPlaying) { musicPlayingIntent = false; musicAudio.pause(); isPlaying = false; }
    else { musicPlayingIntent = true; musicAudio.play().catch(() => { /* ignore */ }); isPlaying = true; requestWakeLock(); }
    updatePlayPauseBtn();
    return;
  }
  if (!ytPlayer) return;
  try {
    if (isPlaying) ytPlayer.pauseVideo();
    else ytPlayer.playVideo();
  } catch { /* ignore */ }
};
$("addCurrentBtn").onclick = () => {
  if (queue[qIndex]) openPlModal(queue[qIndex]);
};
$("hideBtn").onclick = () => {
  $("player").classList.add("hidden");
  $("sheet").classList.add("hidden");
  musicPlayingIntent = false;
  releaseWakeLock();
  try { musicAudio.pause(); } catch { /* ignore */ }
  musicAudio.removeAttribute("src");
  try { musicAudio.load(); } catch { /* ignore */ }
  try { ytPlayer && ytPlayer.stopVideo && ytPlayer.stopVideo(); } catch { /* ignore */ }
  queue = []; qIndex = -1; isPlaying = false; audioMode = false;
  updateActiveTrackRows();
};
$("upnextBtn").onclick = () => { openSheet(); showPane("upnext"); renderQueue(); };
$("lyricsBtn").onclick = () => {
  if (qIndex < 0) return;
  openSheet(); showPane("lyrics"); loadLyrics(queue[qIndex].videoId);
};
async function loadLyrics(videoId) {
  const box = $("lyrics");
  box.textContent = "Loading lyrics…";
  try {
    const d = await api(`/lyrics?videoId=${encodeURIComponent(videoId)}`);
    const text = Array.isArray(d.lyrics) ? d.lyrics.map((l) => l.text).join("\n") : (d.lyrics || "");
    box.innerHTML = esc(text || "No lyrics text returned.") + (d.source ? `<span class="src">${esc(d.source)}</span>` : "");
  } catch (e) { box.textContent = "Lyrics unavailable: " + e.message; }
}

/* ================= track action menu (desktop popover / mobile bottom sheet) ================= */
let ctxTrack = null;
function openCtx(track, x, y) {
  ctxTrack = normTrack(track);
  if (!ctxTrack.videoId) return;
  const m = $("ctxmenu");
  $("ctxHead").textContent = ctxTrack.sub ? `${ctxTrack.title} · ${ctxTrack.sub}` : ctxTrack.title;
  m.classList.remove("hidden");
  if (window.innerWidth <= 760) {
    $("ctxBackdrop").classList.remove("hidden");
    m.style.left = "";
    m.style.top = "";
  } else {
    $("ctxBackdrop").classList.add("hidden");
    m.style.left = Math.max(12, Math.min(x, window.innerWidth - 230)) + "px";
    m.style.top = Math.max(12, Math.min(y, window.innerHeight - 160)) + "px";
  }
}
function closeCtx() {
  $("ctxmenu").classList.add("hidden");
  $("ctxBackdrop").classList.add("hidden");
  ctxTrack = null;
}
$("ctxBackdrop").onclick = closeCtx;
document.addEventListener("click", (e) => {
  if (!e.target.closest("#ctxmenu") && !e.target.closest(".dots")) closeCtx();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeCtx(); closePlModal(); }
});
$("ctxNext").onclick = () => { if (ctxTrack) playNextTrack(ctxTrack); closeCtx(); };
$("ctxAdd").onclick = () => { if (ctxTrack) openPlModal(ctxTrack); closeCtx(); };

/* ================= user playlists (localStorage) ================= */
const PL_KEY = "ytm_user_playlists";
const getPlaylists = () => { try { return JSON.parse(localStorage.getItem(PL_KEY)) || []; } catch { return []; } };
const savePlaylists = (p) => { try { localStorage.setItem(PL_KEY, JSON.stringify(p)); } catch { /* ignore */ } };

function createPlaylist(name) {
  name = (name || "").trim();
  if (!name) return null;
  const pls = getPlaylists();
  const pl = { id: "pl_" + Date.now(), name, tracks: [] };
  pls.unshift(pl);
  savePlaylists(pls);
  return pl;
}
function deletePlaylist(plId) {
  const pls = getPlaylists().filter((p) => p.id !== plId);
  savePlaylists(pls);
}
function addTrackToPlaylist(plId, track) {
  const pls = getPlaylists();
  const pl = pls.find((p) => p.id === plId);
  if (!pl) return false;
  track = normTrack(track);
  if (!pl.tracks.some((t) => t.videoId === track.videoId)) pl.tracks.push(track);
  savePlaylists(pls);
  return true;
}

let plModalTrack = null;
function openPlModal(track) {
  plModalTrack = track ? normTrack(track) : null;
  $("plModalTitle").textContent = plModalTrack ? "Save to playlist" : "Create playlist";
  $("pltarget").textContent = plModalTrack
    ? `${plModalTrack.title}${plModalTrack.sub ? " — " + plModalTrack.sub : ""}`
    : "Name your new playlist or select one to open.";
  renderPlModal();
  $("plmodal").classList.remove("hidden");
  setTimeout(() => $("plname").focus(), 60);
}
function closePlModal() {
  $("plmodal").classList.add("hidden");
  plModalTrack = null;
}
function renderPlModal() {
  const pls = getPlaylists();
  $("pllist").innerHTML = pls.length ? pls.map((p) => `
    <div class="plrow" data-id="${esc(p.id)}">
      <span class="pl-ico">${SVG_NOTE}</span>
      <span class="plname">${esc(p.name)}</span>
      <span class="plcount">${p.tracks.length} ${p.tracks.length === 1 ? "song" : "songs"}</span>
    </div>
  `).join("") : `<div class="recent-empty">No playlists yet — type a name above and tap Create.</div>`;
  $("pllist").querySelectorAll(".plrow").forEach((el) => {
    el.onclick = () => {
      if (plModalTrack) {
        if (addTrackToPlaylist(el.dataset.id, plModalTrack)) {
          const p = getPlaylists().find((x) => x.id === el.dataset.id);
          toast(`Added to ${p.name}`);
          closePlModal();
        }
      } else {
        closePlModal();
        if (mode !== "music") setMode("music");
        showUserPlaylist(el.dataset.id);
      }
    };
  });
}
function handleCreatePlaylist() {
  const pl = createPlaylist($("plname").value);
  if (!pl) { toast("Enter a playlist name"); return; }
  $("plname").value = "";
  if (plModalTrack) {
    addTrackToPlaylist(pl.id, plModalTrack);
    toast(`Created & added to ${pl.name}`);
    closePlModal();
  } else {
    toast(`Created playlist “${pl.name}”`);
    closePlModal();
    if (mode !== "music") setMode("music");
    showLibrary();
  }
}
$("plcreate").onclick = handleCreatePlaylist;
$("plname").addEventListener("keydown", (e) => { if (e.key === "Enter") handleCreatePlaylist(); });
$("plclose").onclick = closePlModal;
$("plmodal").addEventListener("click", (e) => { if (e.target.id === "plmodal") closePlModal(); });

$("newPlTopBtn").onclick = () => openPlModal(null);
$("mobNewPl").onclick = () => openPlModal(null);

/* ================= library view ================= */
function showLibrary() {
  if (mode !== "music") { pushRoute("music"); setMode("music"); }
  setActiveNav("library");
  resultsEl.innerHTML = "";
  homeEl.innerHTML = "";
  $("continue").innerHTML = "";
  const pls = getPlaylists();
  detailEl.innerHTML = `
    <div class="shelf-head">
      <h2 class="shelf-title">Your library <span class="shelf-sub">${pls.length} ${pls.length === 1 ? "playlist" : "playlists"}</span></h2>
      <button class="btn-primary accent" id="libNew" type="button">＋ New playlist</button>
    </div>
    <div class="grid">` + (pls.length ? pls.map((p) => {
      const cover = p.tracks.length ? ytThumb(p.tracks[0].videoId) : "";
      return `
      <button class="card" data-id="${esc(p.id)}" type="button">
        <span class="art">
          ${SVG_NOTE}
          ${cover ? `<img loading="lazy" src="${esc(cover)}" alt="" onerror="this.style.display='none'">` : ""}
          <span class="veil"><span class="playdot">${SVG_PLAY}</span></span>
        </span>
        <span class="meta"><b>${esc(p.name)}</b><span>${p.tracks.length} ${p.tracks.length === 1 ? "song" : "songs"}</span></span>
      </button>`;
    }).join("") : `
      <div class="welcome-card" style="grid-column:1/-1">
        <div>
          <h2>Start your collection</h2>
          <p>Create a playlist here or tap ⋮ on any track to save your favorites.</p>
        </div>
        <button class="btn-primary accent" id="libEmptyNew" type="button">＋ Create playlist</button>
      </div>`) + `</div>`;

  detailEl.querySelectorAll(".card[data-id]").forEach((c) => {
    c.onclick = () => showUserPlaylist(c.dataset.id);
  });
  $("libNew").onclick = () => openPlModal(null);
  const emptyBtn = $("libEmptyNew");
  if (emptyBtn) emptyBtn.onclick = () => openPlModal(null);
  window.scrollTo({ top: 0, behavior: "smooth" });
  setStatus("");
}

function showUserPlaylist(id) {
  setActiveNav("library");
  const pl = getPlaylists().find((p) => p.id === id);
  if (!pl) { showLibrary(); return; }
  const cover = pl.tracks.length ? ytThumb(pl.tracks[0].videoId) : "";
  detailEl.innerHTML = hero("Playlist", cover, pl.name,
    `${pl.tracks.length} ${pl.tracks.length === 1 ? "song" : "songs"} · Local playlist`,
    pl.tracks.length ? pl.tracks[0].videoId : null, null, true) +
    (pl.tracks.length
      ? trackRows(pl.tracks, { removable: true })
      : `<div class="welcome-card"><div><h2>This playlist is empty</h2><p>Search for tracks and tap ⋮ → Add to playlist to add songs here.</p></div></div>`);

  bindRows(detailEl, pl.tracks, (rmIdx) => {
    const pls = getPlaylists();
    const p = pls.find((x) => x.id === id);
    if (!p) return;
    p.tracks.splice(rmIdx, 1);
    savePlaylists(pls);
    toast("Removed from playlist");
    showUserPlaylist(id);
  });
  const hp = $("heroPlay");
  if (hp && pl.tracks.length) hp.onclick = () => play(pl.tracks[0].videoId, pl.tracks[0].title, pl.tracks[0].sub, pl.tracks, 0);
  const delBtn = $("heroDelPl");
  if (delBtn) {
    delBtn.onclick = () => {
      deletePlaylist(id);
      toast(`Deleted playlist “${pl.name}”`);
      showLibrary();
    };
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
  setStatus("");
}
$("libLink").onclick = (e) => { e.preventDefault(); showLibrary(); };
$("mobLib").onclick = () => showLibrary();

/* ================= recent searches ================= */
const RS_KEY = "ytm_recent_searches";
const getRecents = () => { try { return JSON.parse(localStorage.getItem(RS_KEY)) || []; } catch { return []; } };
function saveRecent(q) {
  q = (q || "").trim();
  if (!q) return;
  const r = getRecents().filter((x) => x.toLowerCase() !== q.toLowerCase());
  r.unshift(q);
  try { localStorage.setItem(RS_KEY, JSON.stringify(r.slice(0, 10))); } catch { /* ignore */ }
}
function renderRecents() {
  const panel = $("recentPanel");
  const recents = getRecents();
  panel.innerHTML = `<div class="recent-head">Recent searches</div>` + (recents.length ? recents.map((q, i) => `
    <div class="recent-item" data-i="${i}">
      <span class="clock">${SVG_CLOCK}</span>
      <span class="txt">${esc(q)}</span>
      <button class="rm" data-rm="${i}" type="button" title="Remove">${SVG_CLOSE}</button>
    </div>`).join("") : `<div class="recent-empty">No recent searches</div>`);
  panel.querySelectorAll(".recent-item").forEach((el) => {
    el.onclick = (e) => {
      const rmBtn = e.target.closest("[data-rm]");
      if (rmBtn) {
        const r = getRecents();
        r.splice(+rmBtn.dataset.rm, 1);
        try { localStorage.setItem(RS_KEY, JSON.stringify(r)); } catch { /* ignore */ }
        renderRecents();
        return;
      }
      $("q").value = recents[+el.dataset.i];
      syncClearQ();
      panel.classList.add("hidden");
      doSearch();
    };
  });
}
function syncClearQ() {
  $("clearQBtn").classList.toggle("hidden", !$("q").value.length);
}
$("q").addEventListener("input", syncClearQ);
$("clearQBtn").onclick = () => {
  $("q").value = "";
  syncClearQ();
  $("q").focus();
};
$("q").addEventListener("focus", () => { renderRecents(); $("recentPanel").classList.remove("hidden"); });
$("q").addEventListener("click", () => { renderRecents(); $("recentPanel").classList.remove("hidden"); });
$("q").addEventListener("blur", () => { setTimeout(() => $("recentPanel").classList.add("hidden"), 170); });
$("mobSearch").onclick = () => {
  setActiveNav("search");
  $("q").focus();
  window.scrollTo({ top: 0, behavior: "smooth" });
};

/* ================= continue listening (list view + delete list button) ================= */
const RP_KEY = "ytm_recently_played";
const getPlayed = () => { try { return JSON.parse(localStorage.getItem(RP_KEY)) || []; } catch { return []; } };
const savePlayed = (list) => { try { localStorage.setItem(RP_KEY, JSON.stringify(list)); } catch { /* ignore */ } };

function pushPlayed(t) {
  const track = normTrack(t || {});
  if (!track.videoId) return;
  const list = getPlayed().filter((x) => x.videoId !== track.videoId);
  list.unshift({ ...track, at: Date.now() });
  savePlayed(list.slice(0, 20));
}
function clearContinueList() {
  try { localStorage.removeItem(RP_KEY); } catch { /* ignore */ }
  renderContinue();
  toast("Continue listening cleared");
}
function renderContinue() {
  const box = $("continue");
  const list = getPlayed();
  if (!list.length) {
    box.innerHTML = `
      <div class="welcome-card">
        <div>
          <h2>Welcome to WebTube Music</h2>
          <p>Search any song, artist, album, or playlist above — or build your own playlists in Library.</p>
        </div>
        <div class="welcome-actions">
          <button class="btn-primary accent" id="welcomeNewPl" type="button">＋ New playlist</button>
          <button class="btn-ghost" id="welcomeLib" type="button">Open Library</button>
        </div>
      </div>`;
    $("welcomeNewPl").onclick = () => openPlModal(null);
    $("welcomeLib").onclick = () => showLibrary();
    return;
  }

  box.innerHTML = `
    <div class="shelf-head">
      <h2 class="shelf-title">Continue listening <span class="shelf-sub">${list.length}</span></h2>
      <button class="btn-clear" id="clearContinueBtn" type="button" title="Delete continue listening list">
        ${SVG_TRASH}
        <span>Clear list</span>
      </button>
    </div>` + trackRows(list, { removable: true, showMenuOnRemovable: true });

  $("clearContinueBtn").onclick = clearContinueList;
  bindRows(box, list, (rmIdx) => {
    const updated = getPlayed();
    updated.splice(rmIdx, 1);
    savePlayed(updated);
    renderContinue();
    toast("Removed from history");
  });
}

/* ================= track list view: | Art/SVG | Title | Artist | Duration | Action | ================= */
function trackRows(tracks, opts = {}) {
  const { removable = false, showMenuOnRemovable = false } = opts;
  const activeVid = queue[qIndex]?.videoId || "";
  return `
    <div class="track-list">
      <div class="track-list-header">
        <span></span>
        <span>Track</span>
        <span>Artist</span>
        <span class="col-dur" style="text-align:right">Time</span>
        <span></span>
      </div>
      ${tracks.map((t, i) => {
        const vid = t.videoId || "";
        const artist = artistNames(t) || t.sub || t.author || "Unknown artist";
        const dur = t.duration || t.length || "";
        const thumb = thumbOf(t);
        const playingMatch = Boolean(activeVid && vid === activeVid);
        return `
        <div class="trow${playingMatch ? " is-playing" : ""}" data-vid="${esc(vid)}" data-title="${esc(t.title || "")}" data-sub="${esc(artist)}" data-idx="${i}">
          <span class="trow-art">
            ${SVG_NOTE}
            ${thumb ? `<img loading="lazy" src="${esc(thumb)}" alt="" onerror="this.style.display='none'">` : ""}
            <span class="art-play-veil">${playingMatch ? `<span class="eq-bars${isPlaying ? "" : " paused"}"><i></i><i></i><i></i></span>` : SVG_PLAY}</span>
          </span>
          <span class="trow-title">${esc(t.title || "Untitled")}</span>
          <span class="trow-artist">${esc(artist)}</span>
          <span class="trow-dur">${esc(dur)}</span>
          <span class="trow-actions">
            ${(!removable || showMenuOnRemovable) ? `<button class="dots" data-menu="${i}" type="button" title="More options" aria-label="More options">${SVG_DOTS}</button>` : ""}
            ${removable ? `<button class="dots rm-btn" data-rm="${i}" type="button" title="Remove" aria-label="Remove track">${SVG_CLOSE}</button>` : ""}
          </span>
        </div>`;
      }).join("")}
    </div>`;
}

function bindRows(root, tracks, onRemove) {
  root.querySelectorAll(".trow[data-vid]").forEach((r) => {
    const idx = +r.dataset.idx;
    r.onclick = (e) => {
      if (e.target.closest(".dots")) return;
      if (r.dataset.vid) play(r.dataset.vid, r.dataset.title, r.dataset.sub, tracks, Number.isFinite(idx) ? idx : 0);
    };
    r.oncontextmenu = (e) => {
      if (!r.dataset.vid) return;
      e.preventDefault();
      openCtx({ videoId: r.dataset.vid, title: r.dataset.title, sub: r.dataset.sub }, e.clientX, e.clientY);
    };
  });
  root.querySelectorAll(".dots[data-menu]").forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      const row = b.closest(".trow");
      const rect = b.getBoundingClientRect();
      openCtx({ videoId: row.dataset.vid, title: row.dataset.title, sub: row.dataset.sub }, rect.left - 180, rect.bottom + 6);
    };
  });
  if (onRemove) {
    root.querySelectorAll(".dots[data-rm]").forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        onRemove(+b.dataset.rm);
      };
    });
  }
}

/* ================= search ================= */
document.querySelectorAll("#chips .chip").forEach((c) => {
  c.onclick = () => {
    document.querySelectorAll("#chips .chip").forEach((x) => x.classList.remove("active"));
    c.classList.add("active");
    if ($("q").value.trim()) doSearch();
  };
});
const activeFilter = () => document.querySelector("#chips .chip.active")?.dataset.filter || "";

async function doSearch() {
  if (mode === "youtube") return doYtSearch();
  const q = $("q").value.trim();
  if (!q) return;
  saveRecent(q);
  setActiveNav("search");
  $("recentPanel").classList.add("hidden");
  detailEl.innerHTML = "";
  homeEl.innerHTML = "";
  $("continue").innerHTML = "";
  setStatus("Searching…");
  try {
    const p = new URLSearchParams({ q, limit: 24 });
    if (activeFilter()) p.set("filter", activeFilter());
    const items = await api("/search?" + p);
    setStatus(items.length ? `${items.length} result(s) for “${q}”` : `No results for “${q}”`);

    const trackItems = items.filter((it) => it.resultType === "song" || it.resultType === "video" || (it.videoId && !["album", "artist", "playlist"].includes(it.resultType)));
    const otherItems = items.filter((it) => !trackItems.includes(it));

    let html = "";
    if (trackItems.length) {
      html += `<div class="shelf-head"><h2 class="shelf-title">Tracks <span class="shelf-sub">${trackItems.length}</span></h2></div>` + trackRows(trackItems);
    }
    if (otherItems.length) {
      html += `<div class="shelf-head"><h2 class="shelf-title">${trackItems.length ? "Albums, Artists & Playlists" : "Results"}</h2></div>
        <div class="grid">${otherItems.map((it, i) => card(it, i)).join("")}</div>`;
    }
    resultsEl.innerHTML = html || `<div class="yt-empty">No matching results found.</div>`;

    if (trackItems.length) bindRows(resultsEl, trackItems);
    if (otherItems.length) bindCards(resultsEl, otherItems);
  } catch (e) { setStatus("Search failed: " + e.message); }
}

$("searchBtn").onclick = doSearch;
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter") doSearch(); });

function musicHome() {
  setActiveNav("home");
  resultsEl.innerHTML = "";
  detailEl.innerHTML = "";
  homeEl.innerHTML = "";
  setStatus("");
  renderContinue();
}
const goHome = (e) => {
  if (e) e.preventDefault();
  if (mode === "youtube") {
    if (location.hash !== "#yt") pushRoute("yt");
    showYtHome();
    return;
  }
  musicHome();
};
$("homeLink").onclick = goHome;
$("brandHome").onclick = goHome;
$("mobHome").onclick = goHome;

function card(it, i) {
  const thumb = thumbOf(it);
  const badge = it.resultType ? `<span class="card-type-pill">${esc(it.resultType)}</span>` : "";
  return `<button class="card" data-idx="${i}" type="button" ${it.videoId ? `data-vid="${esc(it.videoId)}" data-title="${esc(it.title || "")}" data-sub="${esc(artistNames(it) || it.author || "")}"` : ""}>
    <span class="art">
      ${SVG_NOTE}
      ${thumb ? `<img loading="lazy" src="${esc(thumb)}" alt="" onerror="this.style.display='none'">` : ""}
      ${badge}
      <span class="veil"><span class="playdot">${SVG_PLAY}</span></span>
    </span>
    <span class="meta"><b>${esc(it.title || it.name || "Untitled")}</b><span>${esc(artistNames(it) || it.author || it.year || it.subscribers || "")}</span></span>
  </button>`;
}
function bindCards(root, items) {
  const playable = items.map(normTrack).filter((t) => t.videoId);
  root.querySelectorAll(".card[data-idx]").forEach((c) => {
    const it = items[+c.dataset.idx];
    if (!it) return;
    c.onclick = () => openResult(it, playable);
    c.oncontextmenu = (e) => {
      if (!it.videoId) return;
      e.preventDefault();
      openCtx(it, e.clientX, e.clientY);
    };
  });
}
function openResult(it, playable) {
  const type = it.resultType;
  if (type === "song" || type === "video") {
    const idx = (playable || []).findIndex((t) => t.videoId === it.videoId);
    play(it.videoId, it.title, artistNames(it), playable, idx);
  }
  else if (type === "album") showAlbum(it.browseId);
  else if (type === "artist") showArtist(it.browseId);
  else if (type === "playlist") showPlaylist(String(it.browseId || "").replace(/^VL/, ""));
  else if (it.videoId) play(it.videoId, it.title, artistNames(it), playable, (playable || []).findIndex((t) => t.videoId === it.videoId));
  else if (it.browseId) showAlbum(it.browseId);
}

/* ================= detail views ================= */
function hero(kind, img, title, sub, firstVidId, radioId, canDeletePlaylist = false) {
  return `<div class="hero">
    <div class="hero-art">
      ${SVG_NOTE}
      ${img ? `<img src="${esc(img)}" alt="" onerror="this.style.display='none'">` : ""}
    </div>
    <div style="min-width:0;flex:1">
      <div class="kicker">${esc(kind)}</div>
      <h1>${esc(title)}</h1>
      <div class="sub">${sub}</div>
      <div class="actions">
        ${firstVidId ? `<button class="btn-primary" id="heroPlay" type="button">${SVG_PLAY} Play all</button>` : ""}
        ${radioId ? `<button class="btn-ghost" id="heroRadio" type="button">Start Radio</button>` : ""}
        ${canDeletePlaylist ? `<button class="btn-ghost danger" id="heroDelPl" type="button">${SVG_TRASH} Delete playlist</button>` : ""}
      </div>
    </div>
  </div>`;
}
const firstVid = (tracks) => (tracks || []).find((t) => t.videoId)?.videoId || null;

async function showAlbum(browseId) {
  setActiveNav("detail");
  setStatus("Loading album…");
  try {
    const a = await api(`/album/${encodeURIComponent(browseId)}`);
    const tracks = a.tracks || [];
    detailEl.innerHTML = hero("Album", thumbOf(a), a.title || "Album",
      `${esc(artistNames({ artists: a.artists }))}${a.year ? " · " + esc(a.year) : ""} · ${tracks.length} songs`,
      firstVid(tracks), null) + trackRows(tracks);
    bindRows(detailEl, tracks);
    const hp = $("heroPlay");
    if (hp && tracks.length) hp.onclick = () => { const t = tracks.find((x) => x.videoId); play(t.videoId, t.title, artistNames(t), tracks, tracks.indexOf(t)); };
    detailEl.scrollIntoView({ behavior: "smooth" });
    setStatus("");
  } catch (e) { setStatus("Album failed: " + e.message); }
}

async function showArtist(channelId) {
  setActiveNav("detail");
  setStatus("Loading artist…");
  try {
    const a = await api(`/artist/${encodeURIComponent(channelId)}`);
    const songs = a.songs?.results || a.songs || [];
    const secs = ["albums", "singles", "videos"]
      .map((sec) => ({ sec, s: a[sec], items: a[sec]?.results || a[sec] || [] }))
      .filter((x) => Array.isArray(x.items) && x.items.length);
    detailEl.innerHTML = hero("Artist", thumbOf(a), a.name || a.title || "Artist", esc(a.subscribers || ""),
      firstVid(songs), channelId) +
      (songs.length ? `<h2 class="shelf-title">Top songs</h2>` + trackRows(songs.slice(0, 10)) : "") +
      secs.map((x) => `<h2 class="shelf-title">${esc(x.s?.title || x.sec)}</h2><div class="shelf-row">` +
        x.items.map((it, i) => card(it, i)).join("") + `</div>`).join("");
    bindRows(detailEl, songs.slice(0, 10));
    detailEl.querySelectorAll(".shelf-row").forEach((row, ri) => bindCards(row, secs[ri].items));
    const hp = $("heroPlay");
    if (hp) hp.onclick = () => { const t = songs.find((x) => x.videoId); play(t.videoId, t.title, artistNames(t), songs, songs.indexOf(t)); };
    const hr = $("heroRadio");
    if (hr) hr.onclick = async () => {
      const t = songs.find((x) => x.videoId);
      if (t) await loadRadio(t.videoId);
    };
    detailEl.scrollIntoView({ behavior: "smooth" });
    setStatus("");
  } catch (e) { setStatus("Artist failed: " + e.message); }
}

async function showPlaylist(playlistId) {
  setActiveNav("detail");
  setStatus("Loading playlist…");
  try {
    const p = await api(`/playlist/${encodeURIComponent(playlistId)}?limit=100`);
    const tracks = p.tracks || [];
    detailEl.innerHTML = hero("Playlist", thumbOf(p), p.title || "Playlist",
      `${esc(p.author?.name || "")} · ${esc(p.trackCount || tracks.length)} songs`,
      firstVid(tracks), playlistId) + trackRows(tracks);
    bindRows(detailEl, tracks);
    const hp = $("heroPlay");
    if (hp && tracks.length) hp.onclick = () => { const t = tracks.find((x) => x.videoId); play(t.videoId, t.title, artistNames(t), tracks, tracks.indexOf(t)); };
    const hr = $("heroRadio");
    if (hr) hr.onclick = async () => {
      const w = await api(`/watch?playlistId=${encodeURIComponent(playlistId)}&limit=25`);
      if (w.tracks?.length) {
        queue = w.tracks.map(normTrack).filter((t) => t.videoId);
        qIndex = 0;
        $("player").classList.remove("hidden");
        loadCurrent();
        showPane("upnext");
      }
    };
    detailEl.scrollIntoView({ behavior: "smooth" });
    setStatus("");
  } catch (e) { setStatus("Playlist failed: " + e.message); }
}

/* ================= YouTube mode ================= */
const MODE_KEY = "ytm_mode";
let mode = "music";
let ytFilter = "videos";
let ytHomeLoaded = false;
let musicViewReady = false;
let musicWasPlaying = false;

function pushRoute(hash) {
  if (location.hash === "#" + hash) return;
  history.pushState(null, "", "#" + hash);
}
function suspendMusic() {
  musicPlayingIntent = false;
  try {
    musicWasPlaying = !musicAudio.paused || !!(ytPlayer?.getPlayerState && ytPlayer.getPlayerState() === window.YT?.PlayerState?.PLAYING);
  } catch { musicWasPlaying = false; }
  try { musicAudio.pause(); } catch { /* ignore */ }
  try { ytPlayer?.pauseVideo?.(); } catch { /* ignore */ }
  $("player").classList.add("hidden");
  $("sheet").classList.add("hidden");
}
function resumeMusic() {
  if (queue.length && qIndex >= 0) {
    $("player").classList.remove("hidden");
    if (musicWasPlaying) {
      musicPlayingIntent = true;
      try { if (musicAudio.src) musicAudio.play(); else ytPlayer?.playVideo?.(); } catch { /* ignore */ }
      requestWakeLock();
    }
  }
  musicWasPlaying = false;
}
function stopYtVideo() {
  ytWatchEl.innerHTML = "";
  ytWatchEl.classList.add("hidden");
}
function setMode(next) {
  if (next !== "youtube") stopYtPlayback();
  if (next === mode) return;
  mode = next;
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* ignore */ }
  const isYt = mode === "youtube";
  document.body.classList.toggle("yt-mode", isYt);
  musicViewEl.classList.toggle("hidden", isYt);
  youtubeViewEl.classList.toggle("hidden", !isYt);
  $("chips").classList.toggle("hidden", isYt);
  $("ytChips").classList.toggle("hidden", !isYt);
  $("libLink").classList.toggle("hidden", isYt);
  $("newPlTopBtn").classList.toggle("hidden", isYt);
  $("modeMusic").classList.toggle("active", !isYt);
  $("modeYt").classList.toggle("active", isYt);
  $("modeMusic").setAttribute("aria-selected", String(!isYt));
  $("modeYt").setAttribute("aria-selected", String(isYt));
  $("brandLabel").innerHTML = isYt
    ? "WebTube <em>Video</em>"
    : "WebTube Music <em>Premium</em>";
  $("q").placeholder = isYt ? "Search YouTube videos" : "Search songs, artists, albums";
  document.title = isYt ? "WebTube (powered by YouTube)" : "WebTube Music (powered by YouTube Music)";
  if (isYt) {
    suspendMusic();
    stopYtVideo();
    ytHomeEl.classList.remove("hidden");
    ytResultsEl.innerHTML = "";
    ytResultsEl.classList.add("hidden");
  } else {
    stopYtVideo();
    ytHomeEl.innerHTML = "";
    ytResultsEl.innerHTML = "";
    ytHomeLoaded = false;
    resumeMusic();
    renderContinue();
  }
  setStatus("");
}
function ytBadge(video) {
  const text = durationText(video);
  if (!text) return "";
  return `<span class="yt-badge${text === "LIVE" ? " live" : ""}">${esc(text)}</span>`;
}
function ytCard(video) {
  const meta = [video.channel, viewText(video.views)].filter(Boolean).join(" • ");
  return `<button class="yt-card" data-vid="${esc(video.videoId)}" type="button">
    <span class="yt-thumb"><img loading="lazy" src="${esc(video.thumbnail || ytThumb(video.videoId))}" alt="">${ytBadge(video)}</span>
    <span class="yt-info"><b>${esc(video.title)}</b><span>${esc(meta)}</span></span>
  </button>`;
}
function bindYtCards(root) {
  root.querySelectorAll(".yt-card[data-vid]").forEach((cardEl) => {
    cardEl.onclick = () => openYtVideo(cardEl.dataset.vid);
  });
}
async function loadYtHome() {
  setStatus("Loading WebTube…");
  try {
    const data = await api("/yt/home");
    const sections = data.sections || [];
    ytHomeEl.innerHTML = sections.length ? sections.map((section) => `
      <section class="yt-section">
        <h2 class="yt-section-title">${esc(section.title)}</h2>
        <div class="yt-row">${(section.videos || []).map(ytCard).join("")}</div>
      </section>`).join("") : `<div class="yt-empty">No videos returned. Try searching above.</div>`;
    bindYtCards(ytHomeEl);
    ytHomeLoaded = true;
    setStatus("");
  } catch (e) {
    ytHomeLoaded = false;
    setStatus("WebTube home failed: " + e.message);
  }
}
function showYtHome(force = false) {
  if (mode !== "youtube") setMode("youtube");
  ytWatchEl.innerHTML = "";
  ytWatchEl.classList.add("hidden");
  ytResultsEl.innerHTML = "";
  ytResultsEl.classList.add("hidden");
  ytHomeEl.classList.remove("hidden");
  if (force || !ytHomeLoaded) loadYtHome();
  else setStatus("");
}
function openYtVideo(videoId) {
  if (!videoId) return;
  if (mode !== "youtube") setMode("youtube");
  pushRoute("yt/" + encodeURIComponent(videoId));
  loadYtVideo(videoId);
}
function ytRelCard(video) {
  const meta = [video.channel, viewText(video.views)].filter(Boolean).join(" • ");
  return `<button class="yt-rel" data-vid="${esc(video.videoId)}" type="button">
    <span class="yt-thumb"><img loading="lazy" src="${esc(video.thumbnail || ytThumb(video.videoId))}" alt="">${ytBadge(video)}</span>
    <span class="yt-rel-info"><b>${esc(video.title)}</b><span>${esc(meta)}</span></span>
  </button>`;
}
async function loadYtVideo(videoId) {
  if (mode !== "youtube") setMode("youtube");
  ytHomeEl.classList.add("hidden");
  ytResultsEl.classList.add("hidden");
  ytWatchEl.classList.remove("hidden");
  renderYtVideo({ videoId, title: "", channel: "", views: "", description: "" }, []);
  setStatus("Loading…");
  window.scrollTo({ top: 0, behavior: "smooth" });
  try {
    const data = await api(`/yt/video/${encodeURIComponent(videoId)}`);
    applyYtDetails(data.video || {}, data.related || []);
    setStatus("");
  } catch {
    setStatus("Details unavailable — playing via the YouTube player.");
  }
}
function applyYtDetails(video, related) {
  const h1 = ytWatchEl.querySelector("h1");
  if (h1 && video.title) { h1.textContent = video.title; document.title = `${video.title} - WebTube`; }
  const who = ytWatchEl.querySelector(".who b");
  if (who && video.channel) who.textContent = video.channel;
  const avatar = ytWatchEl.querySelector(".yt-avatar");
  if (avatar && video.channel) avatar.textContent = video.channel.trim().charAt(0).toUpperCase() || "?";
  const meta = ytWatchEl.querySelector(".who span");
  const metaText = [viewText(video.views), dateText(video.publishDate)].filter(Boolean).join(" • ");
  if (meta && metaText) meta.textContent = metaText;
  if (video.description && !ytWatchEl.querySelector(".yt-description")) {
    const actions = ytWatchEl.querySelector(".yt-actions");
    if (actions) {
      actions.insertAdjacentHTML("afterend", `<div class="yt-description"><b>Description</b>${esc(video.description)}</div>`);
    }
  }
  const list = ytWatchEl.querySelector(".yt-related-list");
  if (list && related.length) {
    list.innerHTML = related.map(ytRelCard).join("");
    list.querySelectorAll(".yt-rel[data-vid]").forEach((cardEl) => {
      cardEl.onclick = () => openYtVideo(cardEl.dataset.vid);
    });
  }
  const audioBtn = $("ytPlayAudio");
  if (audioBtn && video.videoId) {
    audioBtn.onclick = () => {
      const items = [
        { videoId: video.videoId, title: video.title, sub: video.channel },
        ...related.map((item) => ({ videoId: item.videoId, title: item.title, sub: item.channel })),
      ];
      pushRoute("music");
      setMode("music");
      play(video.videoId, video.title, video.channel, items, 0);
    };
  }
}
function stopYtPlayback() {
  teardownYtEmbed();
  document.querySelectorAll("#ytVideo, #ytAudio").forEach((el) => {
    el.pause();
    el.removeAttribute("src");
    el.load();
  });
}
function renderYtVideo(video, related) {
  stopYtPlayback();
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(video.videoId)}`;
  const meta = [viewText(video.views), dateText(video.publishDate)].filter(Boolean).join(" • ");
  const avatar = String(video.channel || "?").trim().charAt(0).toUpperCase() || "?";
  const title = video.title || "Loading…";
  const player = `<div class="yt-player-host" id="ytPlayer"><div class="yt-player-loading">Loading video…</div></div>`;
  const description = video.description
    ? `<div class="yt-description"><b>Description</b>${esc(video.description)}</div>`
    : "";
  const relatedHtml = related.length
    ? related.map(ytRelCard).join("")
    : `<div class="yt-empty">No related videos found.</div>`;
  ytWatchEl.innerHTML = `<div class="yt-watch">
    <div class="yt-watch-main">
      <div class="yt-watch-player">${player}</div>
      <h1>${esc(title)}</h1>
      <div class="yt-watch-meta">
        <span class="yt-avatar">${esc(avatar)}</span>
        <div class="who"><b>${esc(video.channel || "Unknown channel")}</b><span>${esc(meta)}</span></div>
      </div>
      <div class="yt-actions">
        <button class="yt-action" id="ytPlayAudio" type="button">▶ Play audio</button>
        <button class="yt-action" id="ytCopyLink" type="button">Copy link</button>
        <a class="yt-action" href="${esc(watchUrl)}" target="_blank" rel="noopener">Open on YouTube ↗</a>
      </div>
      ${description}
    </div>
    <aside class="yt-related"><h3>Up next</h3><div class="yt-related-list">${relatedHtml}</div></aside>
  </div>`;
  document.title = `${video.title || "Video"} - WebTube`;

  const audioBtn = $("ytPlayAudio");
  if (audioBtn) {
    audioBtn.onclick = () => {
      const list = [
        { videoId: video.videoId, title: video.title, sub: video.channel },
        ...related.map((item) => ({ videoId: item.videoId, title: item.title, sub: item.channel })),
      ];
      pushRoute("music");
      setMode("music");
      play(video.videoId, video.title, video.channel, list, 0);
    };
  }
  const copyBtn = $("ytCopyLink");
  if (copyBtn) {
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        toast("Link copied");
      } catch { toast("Couldn’t copy link"); }
    };
  }
  ytWatchEl.querySelectorAll(".yt-rel[data-vid]").forEach((cardEl) => {
    cardEl.onclick = () => openYtVideo(cardEl.dataset.vid);
  });
  setupYtPlayback(video.videoId, watchUrl, (t, author) => {
    const h1 = ytWatchEl.querySelector("h1");
    if (h1 && (!video.title || h1.textContent === "Loading…") && t) {
      h1.textContent = t;
      document.title = `${t} - WebTube`;
    }
    if (author && (!video.channel || video.channel === "Unknown channel")) {
      const who = ytWatchEl.querySelector(".who b");
      if (who) who.textContent = author;
      const av = ytWatchEl.querySelector(".yt-avatar");
      if (av) av.textContent = author.trim().charAt(0).toUpperCase() || "?";
    }
  });
}
function setupYtPlayback(videoId, watchUrl, onMeta) {
  const host = $("ytPlayer");
  if (!host) return;
  const fallback = (message) => {
    host.innerHTML = `<div class="yt-fallback"><p>${esc(message)}</p><a class="yt-action" href="${esc(watchUrl)}" target="_blank" rel="noopener">Open on YouTube ↗</a></div>`;
  };
  startYtEmbed(videoId, () => setupYtStreams(videoId, host, fallback), onMeta);
}
async function setupYtStreams(videoId, host, fallback) {
  try {
    const data = await api(`/yt/streams/${encodeURIComponent(videoId)}`);
    const streams = data.streams || {};
    if (streams.video && streams.audio) {
      host.innerHTML = `
        <video id="ytVideo" controls autoplay playsinline preload="metadata" src="${esc(streams.video)}"></video>
        <audio id="ytAudio" preload="auto" src="${esc(streams.audio)}"></audio>
        <button class="yt-sound-note hidden" id="ytSoundNote" type="button">Click to enable sound</button>`;
      const video = $("ytVideo"), audio = $("ytAudio"), note = $("ytSoundNote");
      const playAudio = () => {
        audio.play().then(() => note.classList.add("hidden")).catch(() => note.classList.remove("hidden"));
      };
      video.addEventListener("loadedmetadata", () => { audio.currentTime = video.currentTime; });
      video.addEventListener("play", playAudio);
      video.addEventListener("pause", () => audio.pause());
      video.addEventListener("seeking", () => { audio.currentTime = video.currentTime; });
      video.addEventListener("ratechange", () => { audio.playbackRate = video.playbackRate; });
      video.addEventListener("volumechange", () => { audio.volume = video.volume; audio.muted = video.muted; });
      video.addEventListener("waiting", () => audio.pause());
      video.addEventListener("playing", () => { if (audio.paused) playAudio(); });
      video.addEventListener("timeupdate", () => {
        if (audio.readyState >= 1 && Math.abs(audio.currentTime - video.currentTime) > 0.3) {
          audio.currentTime = video.currentTime;
        }
      });
      video.addEventListener("ended", () => audio.pause());
      video.addEventListener("error", () => fallback("Playback failed. Open on YouTube."));
      note.onclick = playAudio;
      if (!video.paused) playAudio();
      return;
    }
    if (streams.muxed) {
      host.innerHTML = `<video id="ytVideo" controls autoplay playsinline preload="metadata" src="${esc(streams.muxed)}"></video>`;
      $("ytVideo").addEventListener("error", () => fallback("Playback failed. Open on YouTube."));
      return;
    }
    fallback("No playable streams found for this video.");
  } catch (e) {
    fallback(e.message || "Video failed to load.");
  }
}
async function doYtSearch() {
  stopYtPlayback();
  const q = $("q").value.trim();
  if (!q) return;
  saveRecent(q);
  $("recentPanel").classList.add("hidden");
  pushRoute("yt");
  ytHomeEl.classList.add("hidden");
  ytWatchEl.innerHTML = "";
  ytWatchEl.classList.add("hidden");
  ytResultsEl.classList.remove("hidden");
  setStatus("Searching WebTube…");
  try {
    const params = new URLSearchParams({ q, filter: ytFilter, limit: 36 });
    const data = await api("/yt/search?" + params);
    const items = data.results || [];
    const label = ytFilter === "songs" ? "Songs" : "Videos";
    setStatus(items.length ? `${items.length} ${label.toLowerCase()} for “${q}”` : `No ${label.toLowerCase()} for “${q}”`);
    ytResultsEl.innerHTML = `<h2 class="yt-section-title">${label} · ${esc(q)}</h2>` +
      (items.length ? `<div class="yt-grid">${items.map(ytCard).join("")}</div>` : `<div class="yt-empty">No results found.</div>`);
    bindYtCards(ytResultsEl);
    window.scrollTo({ top: 0, behavior: "smooth" });
  } catch (e) {
    setStatus("WebTube search failed: " + e.message);
  }
}

document.querySelectorAll("#ytChips .chip").forEach((chip) => {
  chip.onclick = () => {
    document.querySelectorAll("#ytChips .chip").forEach((other) => other.classList.remove("active"));
    chip.classList.add("active");
    ytFilter = chip.dataset.filter || "videos";
    if ($("q").value.trim()) doYtSearch();
  };
});
$("modeMusic").onclick = () => {
  if (mode === "music") return;
  pushRoute("music");
  setMode("music");
};
$("modeYt").onclick = () => {
  if (mode === "youtube") {
    showYtHome();
    return;
  }
  pushRoute("yt");
  setMode("youtube");
  showYtHome();
};

function applyRoute() {
  const hash = location.hash.replace(/^#/, "");
  if (hash === "yt" || hash.startsWith("yt/")) {
    setMode("youtube");
    if (hash.startsWith("yt/") && hash.length > 3) {
      loadYtVideo(decodeURIComponent(hash.slice(3)));
    } else {
      showYtHome();
    }
    return;
  }
  setMode("music");
  try { localStorage.setItem(MODE_KEY, "music"); } catch { /* ignore */ }
  if (!musicViewReady) {
    musicViewReady = true;
    renderContinue();
  }
}

window.addEventListener("popstate", applyRoute);
if (!location.hash) {
  let saved = "music";
  try { saved = localStorage.getItem(MODE_KEY) || "music"; } catch { /* ignore */ }
  if (saved === "youtube") history.replaceState(null, "", "#yt");
}
document.addEventListener("visibilitychange", () => {
  if (musicPlayingIntent && musicAudio.src) {
    if (musicAudio.paused) musicAudio.play().catch(() => { /* ignore */ });
    if (!document.hidden) requestWakeLock();
  }
});

applyRoute();
