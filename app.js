// Global Değişkenler ve Ayarlar
const STORAGE_KEY = 'iptv_playlists';
const STORAGE_META_KEY = 'iptv_playlists_meta';
const DB_NAME = 'iptv_project_db';
const DB_VERSION = 1;
const STORE_NAME = 'playlists';

let playlists = [];
let activeChannels = [];
let categories = new Set();
let hlsPlayer = null;
let selectedCategory = '';
let selectedContentType = '';
let selectedSeries = '';
let selectedSeason = '';

// Yayın URL'sindeki /live/, /movie/, /series/ segmentlerine göre içerik türü tespiti
const CONTENT_TYPE_META = {
    live: { label: 'Canlı Yayın', icon: '🔴' },
    movie: { label: 'Film', icon: '🎬' },
    series: { label: 'Dizi', icon: '📺' },
    other: { label: 'Diğer', icon: '📦' }
};
const CONTENT_TYPE_ORDER = ['live', 'movie', 'series', 'other'];

function detectContentType(url) {
    const lower = String(url || '').toLowerCase();
    if (/\/live\//.test(lower)) return 'live';
    if (/\/movie\//.test(lower)) return 'movie';
    if (/\/series\//.test(lower)) return 'series';
    return 'other';
}

// tvg-name içindeki "... S4 E143" / "S04E143" gibi sezon/bölüm kalıbını ayrıştırır.
// Başında "TR:" gibi kısa bir dil/ülke etiketi olabilir, o kısmı diziye dahil etmez.
function parseSeriesInfo(title) {
    const raw = String(title || '').trim();
    const match = raw.match(/^(?:[A-Za-z]{1,4}\s*:\s*)?(.+?)\s+S(\d{1,3})\s*E(\d{1,4})\b/i);
    if (!match) return null;
    const seriesName = match[1].trim();
    if (!seriesName) return null;
    return {
        seriesName,
        season: parseInt(match[2], 10),
        episode: parseInt(match[3], 10)
    };
}

// Eski kaydedilmiş kanallarda contentType/seriesName gibi alanlar eksik olabilir; tamamlar.
function ensureChannelMeta(ch) {
    const contentType = ch.contentType || detectContentType(ch.url);
    if (contentType !== 'series') {
        return { ...ch, contentType };
    }
    if (ch.seriesName !== undefined) {
        return { ...ch, contentType };
    }
    const info = parseSeriesInfo(ch.title);
    return {
        ...ch,
        contentType,
        seriesName: info ? info.seriesName : (ch.title || '').trim(),
        season: info ? info.season : null,
        episode: info ? info.episode : null
    };
}
let castStatusTimer = null;
let currentPlaylistIndex = -1;

// --- CHROMECAST BAŞLATMA ---
window.__onGCastApiAvailable = function(isAvailable) {
    if (isAvailable && window.cast && window.cast.framework && window.chrome && window.chrome.cast) {
        try {
            window.cast.framework.CastContext.getInstance().setOptions({
                receiverApplicationId: window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
                autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED
            });
        } catch (e) {
            console.error("Chromecast başlatma hatası:", e);
        }
    }
};

// DOM Elementleri
const dom = {
    leftSidebar: document.getElementById('left-sidebar'),
    rightSidebar: document.getElementById('right-sidebar'),
    mobileBackdrop: document.getElementById('mobile-backdrop'), // Eklendi
    btnToggleLeft: document.getElementById('btn-toggle-left'),
    btnToggleRight: document.getElementById('btn-toggle-right'),
    playlistName: document.getElementById('playlist-name'),
    playlistFile: document.getElementById('playlist-file'),
    playlistUrl: document.getElementById('playlist-url'),
    btnAddPlaylist: document.getElementById('btn-add-playlist'),
    savedPlaylists: document.getElementById('saved-playlists'),
    categoryList: document.getElementById('category-list'),
    searchChannel: document.getElementById('search-channel'),
    playerStage: document.getElementById('player-stage'),
    playerShell: document.getElementById('player-shell'),
    btnBackCategories: document.getElementById('btn-back-categories'),
    channelPanel: document.getElementById('channel-panel'),
    channelList: document.getElementById('channel-list'),
    channelCount: document.getElementById('channel-count'),
    videoPlayer: document.getElementById('video-player'),
    playerOverlay: document.getElementById('player-overlay'),
    currentStreamTitle: document.getElementById('current-stream-title'),
    castControls: document.getElementById('cast-controls'),
    btnCastRewind: document.getElementById('btn-cast-rewind'),
    btnCastPlayPause: document.getElementById('btn-cast-playpause'),
    btnCastForward: document.getElementById('btn-cast-forward'),
    castProgress: document.getElementById('cast-progress'),
    castProgressBar: document.getElementById('cast-progress-bar'),
    castCurrentTime: document.getElementById('cast-current-time'),
    castDuration: document.getElementById('cast-duration'),
    toast: document.getElementById('toast')
};

// --- BAŞLANGIÇ İŞLEMLERİ ---
document.addEventListener('DOMContentLoaded', async () => {
    initPlayer();
    initDisclaimerModal();
    loadWatchedState();
    playlists = await loadPlaylistsFromStorage();
    renderPlaylists();
    setupEventListeners();
    updateLayout();
});

function initDisclaimerModal() {
    const storageKey = 'tv_player_disclaimer_accepted';
    const modal = document.getElementById('disclaimer-modal');
    const closeButton = document.getElementById('btn-disclaimer-close');
    const disclaimerLink = document.getElementById('btn-disclaimer-link');

    if (!modal || !closeButton || !disclaimerLink) return;

    const setDisclaimerState = (visible) => {
        if (visible) {
            modal.removeAttribute('hidden');
            modal.style.display = 'flex';
        } else {
            modal.setAttribute('hidden', 'hidden');
            modal.style.display = 'none';
        }
    };

    const hasAccepted = localStorage.getItem(storageKey) === 'true';

    if (hasAccepted) {
        setDisclaimerState(false);
    } else {
        setDisclaimerState(true);
    }

    const dismissDisclaimer = () => {
        try {
            localStorage.setItem(storageKey, 'true');
        } catch (error) {
            console.warn('Disclaimer state could not be saved:', error);
        }
        setDisclaimerState(false);
    };

    disclaimerLink.addEventListener('click', () => {
        setDisclaimerState(true);
    });

    closeButton.addEventListener('click', dismissDisclaimer);

    document.addEventListener('keydown', (event) => {
        if (!modal.hidden && (event.key === 'Escape' || event.key === 'Enter')) {
            dismissDisclaimer();
        }
    });
}

function initPlayer() {
    if (Hls.isSupported()) {
        hlsPlayer = new Hls({
            // Buffer: 10sn çok darmış - küçük bir ağ gecikmesinde bile
            // tamamen boşalıp "duraklat -> başlat" döngüsüne giriyordu.
            // Daha geniş bir hedef + tavan veriyoruz ki oynatıcının
            // nefes payı olsun.
            maxBufferLength: 30,             // hedeflenen ileri buffer (sn)
            maxMaxBufferLength: 60,          // ağ yavaşlarsa büyüyebileceği tavan
            maxBufferSize: 60 * 1000 * 1000, // 60 MB (HD kanallarda erken dolmasın)
            maxBufferHole: 0.5,              // küçük parça boşluklarını tolere et
            backBufferLength: 30,            // geçmiş veriyi gereksiz biriktirme

            // Parça arama toleransı
            maxFragLookUpTolerance: 0.25,

            // Canlı yayını en uçtan değil, hafif geriden takip et.
            // Çok düşük (1-2) tutmak ufak bir gecikmede bile stall'a
            // girip "geri sıçrama/yeniden başlama" hissi yaratıyordu.
            liveSyncDurationCount: 4,
            liveMaxLatencyDurationCount: 10, // bu kadar geriye düşerse zorla senkronize et

            // Hata kurtarma stratejisi: geçici ağ tıkanıklıklarını
            // görünür bir kesintiye dönüştürmeden tolere et
            fragLoadingMaxRetry: 6,
            fragLoadingRetryDelay: 1000,
            fragLoadingMaxRetryTimeout: 8000,
            manifestLoadingMaxRetry: 4,
            manifestLoadingRetryDelay: 1000,
            levelLoadingMaxRetry: 4,
            levelLoadingRetryDelay: 1000,

            // Stall (BUFFER_STALLED) algılanınca sert bir yeniden
            // başlatma yerine önce nazikçe "nudge" dene
            nudgeMaxRetry: 6,
            nudgeOffset: 0.1,
            highBufferWatchdogPeriod: 2,

            // Ekran boyutundan büyük bitrate'lere gereksiz geçiş yapıp
            // sık seviye değişimiyle donmayı tetiklemesin
            capLevelToPlayerSize: true,

            enableWorker: true,
            lowLatencyMode: false
        });
        hlsPlayer.attachMedia(dom.videoPlayer);
    }
}

function showToast(message, isError = false) {
    dom.toast.textContent = message;
    dom.toast.style.borderColor = isError ? '#f38ba8' : '#a6e3a1';
    dom.toast.classList.remove('opacity-0');
    dom.toast.classList.add('opacity-100');
    setTimeout(() => {
        dom.toast.classList.remove('opacity-100');
        dom.toast.classList.add('opacity-0');
    }, 3000);
}

function formatTime(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const minutes = Math.floor(total / 60);
    const secs = String(total % 60).padStart(2, '0');
    return `${minutes}:${secs}`;
}

// HTML enjeksiyonunu (XSS) önlemek için dinamik metinleri kaçışlar.
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// --- İZLENME DURUMU (Netflix benzeri "kaldığın yer" takibi) ---
const WATCHED_STORAGE_KEY = 'iptv_watched_episodes';
let watchedEpisodes = {};     // { [channelUrl]: watchedAtTimestamp }
let lastWatchedBySeries = {}; // { [seriesKey]: channelUrl } -> o dizide en son izlenen bölüm

// Bir bölümü aynı dizinin diğer sezon/bölümlerinden ayırt etmek için anahtar üretir
function seriesKey(ch) {
    return `${(ch.category || 'Diğer').trim()}::${ch.seriesName || ch.title}`;
}

function loadWatchedState() {
    try {
        const raw = localStorage.getItem(WATCHED_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            watchedEpisodes = parsed.watched || {};
            lastWatchedBySeries = parsed.lastBySeries || {};
        }
    } catch (e) {}
}

function saveWatchedState() {
    try {
        localStorage.setItem(WATCHED_STORAGE_KEY, JSON.stringify({
            watched: watchedEpisodes,
            lastBySeries: lastWatchedBySeries
        }));
    } catch (e) {}
}

function isEpisodeWatched(ch) {
    return ch.contentType === 'series' && !!watchedEpisodes[ch.url];
}

// Bu bölüm, kullanıcının o dizide en son bıraktığı yer mi?
function isContinueEpisode(ch) {
    return ch.contentType === 'series' && lastWatchedBySeries[seriesKey(ch)] === ch.url;
}

function markEpisodeWatched(ch) {
    if (!ch || ch.contentType !== 'series' || !ch.url) return;
    watchedEpisodes[ch.url] = Date.now();
    lastWatchedBySeries[seriesKey(ch)] = ch.url;
    saveWatchedState();
    refreshChannelListWatchedState();
}

// Bölüm listesi zaten ekrandaysa, kaydırma konumunu koruyarak rozetleri günceller
function refreshChannelListWatchedState() {
    if (!dom.channelPanel || dom.channelPanel.classList.contains('hidden')) return;
    const scrollTop = dom.channelList ? dom.channelList.scrollTop : 0;
    filterAndRenderChannels();
    if (dom.channelList) dom.channelList.scrollTop = scrollTop;
}

// --- ERİŞİLEBİLİR MODAL (prompt/confirm yerine) ---
// Bir söz (Promise) döndürür: metin girişinde girilen değer veya null,
// onay modunda true/false.
function showDialog({ title, message = '', defaultValue = null, confirmLabel = 'Tamam', cancelLabel = 'İptal' } = {}) {
    const dialog = document.getElementById('app-dialog');
    const form = document.getElementById('app-dialog-form');
    const titleEl = document.getElementById('app-dialog-title');
    const messageEl = document.getElementById('app-dialog-message');
    const inputEl = document.getElementById('app-dialog-input');
    const confirmBtn = document.getElementById('app-dialog-confirm');
    const cancelBtn = document.getElementById('app-dialog-cancel');

    // <dialog> desteklenmiyorsa yerel prompt/confirm'e düş
    if (!dialog || typeof dialog.showModal !== 'function') {
        if (defaultValue !== null) {
            const res = window.prompt(title, defaultValue);
            return Promise.resolve(res);
        }
        return Promise.resolve(window.confirm(`${title}${message ? '\n' + message : ''}`));
    }

    const isPrompt = defaultValue !== null;
    titleEl.textContent = title || '';
    messageEl.textContent = message || '';
    messageEl.classList.toggle('hidden', !message);
    confirmBtn.textContent = confirmLabel;
    cancelBtn.textContent = cancelLabel;

    if (isPrompt) {
        inputEl.value = defaultValue;
        inputEl.classList.remove('hidden');
    } else {
        inputEl.value = '';
        inputEl.classList.add('hidden');
    }

    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            form.removeEventListener('submit', onSubmit);
            cancelBtn.removeEventListener('click', onCancel);
            dialog.removeEventListener('cancel', onCancel);
            dialog.removeEventListener('close', onClose);
            if (dialog.open) dialog.close();
            resolve(value);
        };
        const onSubmit = (e) => {
            e.preventDefault();
            finish(isPrompt ? inputEl.value.trim() : true);
        };
        const onCancel = (e) => {
            e?.preventDefault?.();
            finish(isPrompt ? null : false);
        };
        const onClose = () => finish(isPrompt ? null : false);

        form.addEventListener('submit', onSubmit);
        cancelBtn.addEventListener('click', onCancel);
        dialog.addEventListener('cancel', onCancel);
        dialog.addEventListener('close', onClose);

        dialog.showModal();
        if (isPrompt) {
            inputEl.focus();
            inputEl.select();
        } else {
            confirmBtn.focus();
        }
    });
}

function getCastMediaSession() {
    if (!window.cast || !window.cast.framework) return null;
    const castContext = cast.framework.CastContext.getInstance();
    const castSession = castContext.getCurrentSession();
    if (!castSession || typeof castSession.getMediaSession !== 'function') return null;
    return castSession.getMediaSession();
}

function updateCastControls() {
    const mediaSession = getCastMediaSession();
    
    // Aktif bir yayın yoksa kontrolleri gizle ve sıfırla
    if (!mediaSession) {
        dom.castControls?.classList.add('hidden');
        if (dom.castCurrentTime) dom.castCurrentTime.textContent = '00:00';
        if (dom.castDuration) dom.castDuration.textContent = '00:00';
        if (dom.castProgress) dom.castProgress.style.width = '0%';
        return;
    }

    dom.castControls?.classList.remove('hidden');

    // 1. Oynatma (Play/Pause) Durumu
    const playerState = mediaSession.playerState ?? chrome.cast.media.PlayerState.IDLE;
    const isPaused = playerState === chrome.cast.media.PlayerState.PAUSED;
    
    if (dom.btnCastPlayPause) {
        dom.btnCastPlayPause.textContent = isPaused ? '▶️' : '⏸️';
        dom.btnCastPlayPause.title = isPaused ? 'Devam et' : 'Durdur';
    }

    // 2. Süre ve İlerleme Hesaplaması 
    const rawCurrentTime = mediaSession.getEstimatedTime ? mediaSession.getEstimatedTime() : (mediaSession.currentTime || 0);
    const rawDuration = Number(mediaSession.media?.duration || 0);
    
    const currentTime = Number.isFinite(rawCurrentTime) && rawCurrentTime >= 0 ? rawCurrentTime : 0;
    const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
    const hasDuration = duration > 0;
    const percent = hasDuration ? Math.min(100, (currentTime / duration) * 100) : 0;

    // 3. Arayüzü (DOM) Güncelle
    if (dom.castCurrentTime) {
        dom.castCurrentTime.textContent = formatTime(currentTime);
    }
    if (dom.castDuration) {
        dom.castDuration.textContent = hasDuration ? formatTime(duration) : 'LIVE';
    }
    if (dom.castProgress) {
        dom.castProgress.style.width = `${percent}%`;
    }
    if (dom.castProgressBar) {
        dom.castProgressBar.classList.toggle('opacity-60', !hasDuration);
    }
}

function startCastStatusPolling() {
    if (castStatusTimer) return;
    castStatusTimer = window.setInterval(() => updateCastControls(), 1000);
}

function seekCastMedia(deltaSeconds) {
    const mediaSession = getCastMediaSession();
    if (!mediaSession) return;
    const request = new chrome.cast.media.SeekRequest();
    const targetTime = Math.max(0, Number(mediaSession.currentTime || 0) + deltaSeconds);
    request.currentTime = targetTime;
    mediaSession.seek(request);
    setTimeout(updateCastControls, 300);
}

function seekCastToPercent(percent) {
    const mediaSession = getCastMediaSession();
    if (!mediaSession) return;
    const duration = Number(mediaSession.media?.duration || 0);
    if (!duration) return;
    const request = new chrome.cast.media.SeekRequest();
    request.currentTime = Math.max(0, Math.min(duration, (percent / 100) * duration));
    mediaSession.seek(request);
    setTimeout(updateCastControls, 300);
}

// --- YENİLENMİŞ OYNATICI OVERLAY (CHROMECAST VE LOKAL) ---
function showPlayerOverlay(message, options = {}) {
    const { isError = false, showSpinner = true, image = '', subtitle = '', variant = 'loading' } = options;
    const isActive = variant === 'active'; // Chromecast yayını aktif mi?

    const safeMessage = escapeHtml(message);
    const safeImage = escapeHtml(image);
    const safeSubtitle = escapeHtml(subtitle);

    // Daha estetik bir tasarıma sahip HTML şablonu
    dom.playerOverlay.innerHTML = `
        <div class="w-full h-full flex items-center justify-center relative overflow-hidden ${isActive ? 'bg-[radial-gradient(circle_at_top,_rgba(166,227,161,0.18),_transparent_45%),rgba(17,17,27,0.9)]' : 'bg-[radial-gradient(circle_at_top,_rgba(137,180,250,0.18),_transparent_45%),rgba(17,17,27,0.92)]'}">
            <div class="absolute inset-0 bg-[linear-gradient(135deg,rgba(255,255,255,0.06),transparent_40%,rgba(255,255,255,0.03))]"></div>

            <div class="relative z-10 flex flex-col items-center justify-center text-center px-6 max-w-sm">
                
                <div class="flex items-center gap-2 px-3 py-1.5 rounded-full border border-white/10 bg-white/10 backdrop-blur-md mb-4">
                    <span class="w-2 h-2 rounded-full ${isActive ? 'bg-[#a6e3a1] animate-pulse' : 'bg-[#89b4fa]'}"></span>
                    <span class="text-[11px] uppercase tracking-[0.25em] text-[#cdd6f4]">${isActive ? 'Yayın Aktif' : 'Hazırlanıyor'}</span>
                </div>

                ${showSpinner ? `<div class="w-12 h-12 ${isActive ? 'border-4 border-[#a6e3a1]/25 border-t-[#a6e3a1]' : 'border-4 border-[#89b4fa]/25 border-t-[#89b4fa]'} rounded-full animate-spin mb-4"></div>` : ''}

                ${image ? `<img src="${safeImage}" class="w-20 h-20 object-cover rounded-xl mb-4 border border-white/10 shadow-lg shadow-black/40 bg-[#11111b]" onerror="this.style.display='none'">` : ''}
                
                <div class="text-sm font-semibold text-[#f8f8f2]">${safeMessage}</div>
                
                ${subtitle ? `<div class="text-xs text-[#a6adc8] mt-1">${safeSubtitle}</div>` : ''}

                ${isError ? '<div class="text-xs text-[#f38ba8] mt-2">Yayın başlatılamadı.</div>' : ''}
                ${isActive ? '<div class="text-[11px] text-[#a6adc8] mt-2">Chromecast ekranında yayın devam ediyor</div>' : ''}
            </div>
        </div>
    `;
    dom.playerOverlay.classList.remove('hidden'); // Overlay'i göster
}

function hidePlayerOverlay() {
    dom.playerOverlay.innerHTML = '';
    dom.playerOverlay.classList.add('hidden');
}

dom.btnCastRewind?.addEventListener('click', () => seekCastMedia(-10));
dom.btnCastForward?.addEventListener('click', () => seekCastMedia(30));
dom.castProgressBar?.addEventListener('click', (event) => {
    const rect = dom.castProgressBar.getBoundingClientRect();
    const percent = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
    seekCastToPercent(percent);
});
dom.btnCastPlayPause?.addEventListener('click', () => {
    const mediaSession = getCastMediaSession();
    if (!mediaSession) return;
    if (mediaSession.playerState === chrome.cast.media.PlayerState.PAUSED) {
        mediaSession.play(new chrome.cast.media.PlayRequest());
    } else {
        mediaSession.pause(new chrome.cast.media.PauseRequest());
    }
    setTimeout(updateCastControls, 300);
});

startCastStatusPolling();

function bindCastMediaSessionListeners(mediaSession) {
    if (!mediaSession || mediaSession.__castListenersBound) return;
    mediaSession.__castListenersBound = true;
    mediaSession.addUpdateListener(() => updateCastControls());
    mediaSession.addMediaListener?.(() => updateCastControls());
}

// --- M3U PARSER ---
function parseM3U(m3uContent) {
    const channels = [];
    const parsedCategories = new Set();
    const normalizedContent = String(m3uContent || '').replace(/^\uFEFF/, '');
    const lines = normalizedContent.split(/\r?\n/);
    let currentChannel = null;

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        if (line.startsWith('#EXTINF:')) {
            const separatorIndex = line.lastIndexOf(',');
            const metadata = separatorIndex !== -1 ? line.slice(8, separatorIndex).trim() : line.slice(8).trim();
            const fallbackTitle = separatorIndex !== -1 ? line.slice(separatorIndex + 1).trim() : 'Bilinmeyen Yayın';

            const tvgNameMatch = metadata.match(/tvg-name\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/i);
            const groupTitleMatch = metadata.match(/group-title\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/i);
            const tvgLogoMatch = metadata.match(/tvg-logo\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/i);

            const title = (tvgNameMatch ? tvgNameMatch[1] || tvgNameMatch[2] || tvgNameMatch[3] : '') || fallbackTitle || 'Bilinmeyen Yayın';
            const category = (groupTitleMatch ? groupTitleMatch[1] || groupTitleMatch[2] || groupTitleMatch[3] : '') || 'Diğer';
            const logo = (tvgLogoMatch ? tvgLogoMatch[1] || tvgLogoMatch[2] || tvgLogoMatch[3] : '') || '';

            currentChannel = { title, category, logo, url: '', order: channels.length };
            parsedCategories.add(category);
            continue;
        }

        if (!currentChannel || line.startsWith('#')) continue;

        if (line.startsWith('http://') || line.startsWith('https://') || line.startsWith('rtmp://') || line.startsWith('udp://')) {
            currentChannel.url = line;
            const contentType = detectContentType(line);
            const extra = { contentType };
            if (contentType === 'series') {
                const info = parseSeriesInfo(currentChannel.title);
                extra.seriesName = info ? info.seriesName : (currentChannel.title || '').trim();
                extra.season = info ? info.season : null;
                extra.episode = info ? info.episode : null;
            }
            channels.push({ ...currentChannel, ...extra, order: channels.length });
            currentChannel = null;
        }
    }

    categories = parsedCategories;
    return channels;
}

// --- VERİTABANI YÖNETİMİ ---
function makePlaylistId(index = 0) {
    return `playlist-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`;
}

function openPlaylistsDB() {
    return new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error('IndexedDB desteklenmiyor.'));
        const request = window.indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains(STORE_NAME)) {
                request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function getPlaylistFromDB(db, id) {
    return new Promise((resolve, reject) => {
        const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}

async function savePlaylistsToStorage(playlistList) {
    const manifest = playlistList.map((pl, i) => ({
        id: pl.id || makePlaylistId(i), name: pl.name, type: pl.type || 'local', url: pl.url || '', channelCount: pl.channels ? pl.channels.length : 0
    }));

    try { localStorage.setItem(STORAGE_META_KEY, JSON.stringify(manifest)); } catch (e) {}

    try {
        const db = await openPlaylistsDB();
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        await new Promise(r => { store.clear().onsuccess = r; });

        for (const pl of playlistList) {
            await new Promise(r => { store.put({ ...pl, id: pl.id || makePlaylistId(), channels: pl.channels || [] }).onsuccess = r; });
        }
    } catch (error) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(playlistList));
    }
}

async function loadPlaylistsFromStorage() {
    try {
        const manifestRaw = localStorage.getItem(STORAGE_META_KEY);
        if (manifestRaw) {
            const manifest = JSON.parse(manifestRaw);
            const db = await openPlaylistsDB();
            const loaded = [];
            for (const entry of manifest) {
                const pl = await getPlaylistFromDB(db, entry.id);
                if (pl) loaded.push({ ...pl, id: entry.id, name: entry.name, type: entry.type, url: entry.url });
            }
            if (loaded.length > 0) return loaded;
        }
    } catch (e) {}

    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) return JSON.parse(raw).map((pl, i) => ({ ...pl, id: pl.id || makePlaylistId(i) }));
    } catch (e) {}
    return [];
}

// --- ARAYÜZ GÜNCELLEMELERİ ---
function renderPlaylists() {
    dom.savedPlaylists.innerHTML = '';
    if (playlists.length === 0) {
        dom.savedPlaylists.innerHTML = '<div class="text-xs text-[#a6adc8] text-center py-4">Kayıtlı liste yok.</div>';
        return;
    }

    playlists.forEach((pl, index) => {
        const item = document.createElement('div');
        item.className = "flex items-center justify-between p-2 rounded bg-[#1e1e2e] hover:bg-[#313244] group transition";

        const typeLabel = pl.type === 'local' ? '📁 Lokal' : '🌐 Web';

        // Listeyi açan bölüm: klavye ile erişilebilir buton
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'flex-1 min-w-0 pr-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#cba6f7] rounded';
        openBtn.title = pl.name;
        openBtn.setAttribute('aria-label', `${pl.name} listesini yükle`);
        openBtn.innerHTML = `
            <div class="text-sm font-semibold truncate text-[#cdd6f4]">${escapeHtml(pl.name)}</div>
            <div class="text-xs text-[#a6adc8]">${typeLabel} • ${pl.channels.length} Kanal</div>
        `;
        openBtn.addEventListener('click', () => loadPlaylist(index));

        // Aksiyon butonları: dokunmatikte her zaman görünür, işaretçide hover ile
        const actions = document.createElement('div');
        actions.className = 'flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition';

        if (pl.type === 'web') {
            const updateBtn = document.createElement('button');
            updateBtn.type = 'button';
            updateBtn.className = 'text-[#a6e3a1] hover:text-[#94e2d5] p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#a6e3a1] rounded';
            updateBtn.title = 'Listeyi Güncelle';
            updateBtn.setAttribute('aria-label', `${pl.name} listesini güncelle`);
            updateBtn.textContent = '🔄';
            updateBtn.addEventListener('click', (e) => updateOnlinePlaylist(index, e));
            actions.appendChild(updateBtn);
        }

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'text-[#89b4fa] hover:text-[#cdd6f4] p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa] rounded';
        editBtn.title = 'Düzenle';
        editBtn.setAttribute('aria-label', `${pl.name} listesini yeniden adlandır`);
        editBtn.textContent = '✏️';
        editBtn.addEventListener('click', (e) => editPlaylist(index, e));
        actions.appendChild(editBtn);

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'text-[#f38ba8] hover:text-[#f2cdcd] p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#f38ba8] rounded';
        deleteBtn.title = 'Sil';
        deleteBtn.setAttribute('aria-label', `${pl.name} listesini sil`);
        deleteBtn.textContent = '🗑️';
        deleteBtn.addEventListener('click', (e) => deletePlaylist(index, e));
        actions.appendChild(deleteBtn);

        item.appendChild(openBtn);
        item.appendChild(actions);
        dom.savedPlaylists.appendChild(item);
    });
}

// Kaydet butonu için yükleme durumu (çift gönderimi engeller)
function setAddButtonLoading(isLoading) {
    const btn = dom.btnAddPlaylist;
    if (!btn) return;
    if (isLoading) {
        btn.dataset.originalText = btn.textContent;
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.innerHTML = '<span class="w-4 h-4 border-2 border-[#11111b]/40 border-t-[#11111b] rounded-full animate-spin"></span><span>Yükleniyor…</span>';
    } else {
        btn.removeAttribute('aria-busy');
        btn.textContent = btn.dataset.originalText || 'Kaydet';
        updateSaveButtonState();
    }
}

function readFileAsText(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.onerror = () => reject(reader.error || new Error('Dosya okunamadı.'));
        reader.readAsText(file);
    });
}

dom.btnAddPlaylist.addEventListener('click', async () => {
    if (dom.btnAddPlaylist.disabled) return;

    const url = dom.playlistUrl.value.trim();
    const file = dom.playlistFile.files[0];
    let name = dom.playlistName.value.trim();

    if (!name) {
        name = await showDialog({
            title: 'Playlist adını girin',
            defaultValue: file ? file.name.replace(/\.[^/.]+$/, '') : 'Yeni Liste',
            confirmLabel: 'Kaydet'
        });
        if (!name) return showToast("Playlist adı boş olamaz.", true);
        dom.playlistName.value = name;
    }

    setAddButtonLoading(true);
    try {
        if (file) {
            showToast("Dosya okunuyor...");
            const content = await readFileAsText(file);
            const channels = parseM3U(content);
            if (!channels.length) return showToast("Geçerli kanal bulunamadı.", true);
            await savePlaylistData(name, 'local', channels);
        } else if (url) {
            showToast("Liste çekiliyor...");
            const response = await fetch(url);
            if (!response.ok) throw new Error('Sunucu yanıt vermedi');
            const content = await response.text();
            const channels = parseM3U(content);
            if (!channels.length) return showToast("Geçerli kanal bulunamadı.", true);
            await savePlaylistData(name, 'web', channels, url);
        }
    } catch (err) {
        console.error("Liste ekleme hatası:", err);
        showToast("Liste yüklenemedi. CORS engeli olabilir; listeyi lokal dosya olarak yüklemeyi deneyin.", true);
    } finally {
        setAddButtonLoading(false);
    }
});

async function savePlaylistData(name, type, channels, url = '') {
    playlists.push({ id: makePlaylistId(playlists.length), name, type, url, channels });
    await savePlaylistsToStorage(playlists);
    dom.playlistName.value = ''; dom.playlistUrl.value = ''; dom.playlistFile.value = '';
    updateSaveButtonState();
    renderPlaylists();
    showToast(`"${name}" kaydedildi!`);
    loadPlaylist(playlists.length - 1);
}

window.deletePlaylist = async (index, event) => {
    event?.stopPropagation?.();
    const pl = playlists[index];
    if (!pl) return;
    const confirmed = await showDialog({
        title: 'Listeyi sil',
        message: `"${pl.name}" listesi kalıcı olarak silinsin mi? Bu işlem geri alınamaz.`,
        confirmLabel: 'Sil',
        cancelLabel: 'Vazgeç'
    });
    if (!confirmed) return;
    playlists.splice(index, 1);
    if (currentPlaylistIndex === index) {
        currentPlaylistIndex = -1;
    } else if (currentPlaylistIndex > index) {
        currentPlaylistIndex -= 1;
    }
    await savePlaylistsToStorage(playlists);
    renderPlaylists();
    showToast(`"${pl.name}" silindi.`);
};

window.editPlaylist = async (index, event) => {
    event?.stopPropagation?.();
    if (!playlists[index]) return;
    const newName = await showDialog({
        title: 'Playlist adını güncelleyin',
        defaultValue: playlists[index].name,
        confirmLabel: 'Kaydet'
    });
    if (newName && newName.trim()) {
        playlists[index].name = newName.trim();
        await savePlaylistsToStorage(playlists);
        renderPlaylists();
    }
};

window.updateOnlinePlaylist = async (index, event) => {
    event.stopPropagation();
    const pl = playlists[index];
    
    if (pl.type !== 'web' || !pl.url) return;

    showToast(`"${pl.name}" güncelleniyor...`);
    
    try {
        const response = await fetch(pl.url);

        if (!response.ok) throw new Error('Sunucu yanıt vermedi');

        const content = await response.text();
        const channels = parseM3U(content);
        
        if (!channels.length) {
            showToast("Güncel listede geçerli kanal bulunamadı.", true);
            return;
        }
        
        // Yeni kanalları kaydet
        playlists[index].channels = channels;
        await savePlaylistsToStorage(playlists);
        
        // Sol menüyü yenile
        renderPlaylists();
        showToast(`"${pl.name}" güncellendi! (${channels.length} kanal)`);
        
        // Eğer güncellenen liste o an sahnede açıksa, görünümü de yenile
        if (currentPlaylistIndex === index) {
            loadPlaylist(index);
        }
        
    } catch (err) {
        console.error("Liste güncelleme hatası:", err);
        showToast("Liste güncellenemedi. (Bağlantı veya CORS sorunu)", true);
    }
};

window.loadPlaylist = (index) => {
    if (!playlists[index]) return;
    currentPlaylistIndex = index;
    // Eski kaydedilmiş listelerde contentType/seriesName alanları olmayabilir; eksikse tamamla.
    activeChannels = (playlists[index].channels || []).map(ensureChannelMeta);
    categories = new Set();
    activeChannels.forEach(ch => categories.add((ch.category || 'Diğer').trim()));
    selectedCategory = '';
    selectedContentType = '';
    selectedSeries = '';
    selectedSeason = '';

    showToast(`"${playlists[index].name}" yüklendi.`);
    filterAndRenderChannels();

    if (window.innerWidth < 768) {
        toggleSidebar('left');
        setTimeout(() => toggleSidebar('right'), 300);
    }
};

dom.searchChannel.addEventListener('input', debounce(filterAndRenderChannels, 300));
dom.btnBackCategories.addEventListener('click', () => {
    if (dom.searchChannel.value.trim()) {
        dom.searchChannel.value = '';
        filterAndRenderChannels();
        return;
    }
    if (selectedContentType === 'series' && selectedSeason) {
        selectedSeason = '';
        filterAndRenderChannels();
        return;
    }
    selectedCategory = '';
    selectedSeries = '';
    selectedSeason = '';
    filterAndRenderChannels();
});

function filterAndRenderChannels() {
    const search = dom.searchChannel.value.toLowerCase().trim();

    if (!search) {
        // Seviye 1: İçerik türü seçilmemiş -> Canlı Yayın / Film / Dizi / Diğer
        if (!selectedContentType) {
            dom.categoryList.classList.remove('hidden');
            dom.channelPanel.classList.add('hidden');
            renderContentTypes();
            return;
        }
        // Seviye 2: Tür seçili, kategori seçilmemiş -> o türün kategorileri
        if (!selectedCategory) {
            dom.categoryList.classList.remove('hidden');
            dom.channelPanel.classList.add('hidden');
            renderCategories();
            return;
        }
        if (selectedContentType === 'series') {
            // Seviye 3: Kategori seçili, dizi seçilmemiş -> o kategorideki diziler
            if (!selectedSeries) {
                dom.categoryList.classList.remove('hidden');
                dom.channelPanel.classList.add('hidden');
                renderSeriesList();
                return;
            }
            // Seviye 4: Dizi seçili, sezon seçilmemiş -> sezonlar
            if (!selectedSeason) {
                dom.categoryList.classList.remove('hidden');
                dom.channelPanel.classList.add('hidden');
                renderSeasonsList();
                return;
            }
        }
    }

    // Son seviye: bölüm/kanal listesi (kategori/sezon seçili veya arama yapılıyor)
    dom.categoryList.classList.add('hidden');
    dom.channelPanel.classList.remove('hidden');

    const filtered = activeChannels
        .filter(ch => {
            const typeMatch = !selectedContentType || ch.contentType === selectedContentType;
            const categoryMatch = !selectedCategory || (ch.category || 'Diğer').trim() === selectedCategory;
            let seriesMatch = true;
            let seasonMatch = true;
            if (selectedContentType === 'series') {
                seriesMatch = !selectedSeries || (ch.seriesName || ch.title) === selectedSeries;
                if (selectedSeason) {
                    seasonMatch = selectedSeason === '__none__'
                        ? (ch.season === null || ch.season === undefined)
                        : String(ch.season) === String(selectedSeason);
                }
            }
            const searchMatch = !search || ch.title.toLowerCase().includes(search);
            return typeMatch && categoryMatch && seriesMatch && seasonMatch && searchMatch;
        })
        .sort((a, b) => {
            if (selectedContentType === 'series' && selectedSeason && !search) {
                return (a.episode ?? 0) - (b.episode ?? 0);
            }
            return (a.order ?? 0) - (b.order ?? 0);
        });

    dom.channelCount.textContent = `${filtered.length} Kanal`;
    renderChannelList(filtered);
}

// Seçili kategorideki dizileri listeler (yalnızca 'series' türü için)
function renderSeriesList() {
    dom.categoryList.innerHTML = '';
    const frag = document.createDocumentFragment();

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'w-full text-left text-sm text-[#89b4fa] hover:text-[#cdd6f4] flex items-center gap-2 py-2 px-1 mb-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa] rounded';
    backBtn.innerHTML = `← Kategoriler <span class="text-[#a6adc8]">(${escapeHtml(selectedCategory)})</span>`;
    backBtn.onclick = () => {
        selectedCategory = '';
        selectedSeries = '';
        selectedSeason = '';
        filterAndRenderChannels();
    };
    frag.appendChild(backBtn);

    const catChannels = activeChannels.filter(ch => ch.contentType === 'series' && (ch.category || 'Diğer').trim() === selectedCategory);

    if (!catChannels.length) {
        dom.channelCount.textContent = '0 Dizi';
        const empty = document.createElement('div');
        empty.className = 'text-center text-sm text-[#a6adc8] py-8';
        empty.textContent = 'Bu kategoride dizi yok.';
        frag.appendChild(empty);
        dom.categoryList.appendChild(frag);
        return;
    }

    const seriesCounts = new Map();
    catChannels.forEach(ch => {
        const name = ch.seriesName || ch.title;
        seriesCounts.set(name, (seriesCounts.get(name) || 0) + 1);
    });
    const seriesNames = Array.from(seriesCounts.keys()).sort((a, b) => a.localeCompare(b, 'tr'));
    dom.channelCount.textContent = `${seriesNames.length} Dizi`;

    seriesNames.forEach(name => {
        const count = seriesCounts.get(name);
        const episodesOfSeries = catChannels.filter(ch => (ch.seriesName || ch.title) === name);
        const watchedCount = episodesOfSeries.filter(ch => isEpisodeWatched(ch)).length;
        const hasContinue = episodesOfSeries.some(ch => isContinueEpisode(ch));
        const watchedPercent = count > 0 ? Math.round((watchedCount / count) * 100) : 0;

        const button = document.createElement('button');
        button.type = 'button';
        button.title = name;
        button.setAttribute('aria-label', `${name} dizisi, ${count} bölüm${watchedCount ? `, ${watchedCount} izlendi` : ''}`);
        button.className = 'w-full text-left p-3 rounded bg-[#1e1e2e] hover:bg-[#313244] border transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa] ' +
            (hasContinue ? 'border-[#a6e3a1] hover:border-[#a6e3a1]' : 'border-[#313244] hover:border-[#89b4fa]');

        const progressBar = watchedCount > 0
            ? `<div class="mt-2 h-1 w-full rounded-full bg-[#313244] overflow-hidden"><div class="h-full rounded-full ${watchedPercent >= 100 ? 'bg-[#89b4fa]' : 'bg-[#a6e3a1]'}" style="width:${watchedPercent}%"></div></div>`
            : '';
        const statusLabel = hasContinue
            ? `<span class="text-[9px] font-bold text-[#11111b] bg-[#a6e3a1] px-1.5 py-0.5 rounded-full flex-shrink-0">▶ KALDIĞIN YER</span>`
            : (watchedCount > 0
                ? `<span class="text-[10px] text-[#a6adc8] flex-shrink-0">${watchedCount}/${count} izlendi</span>`
                : `<span class="text-[10px] bg-[#313244] px-2 py-1 rounded text-[#a6adc8] flex-shrink-0">${count} bölüm</span>`);

        button.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <span class="font-semibold text-[#cdd6f4] truncate">${escapeHtml(name)}</span>
                ${statusLabel}
            </div>
            ${progressBar}
        `;
        button.onclick = () => {
            selectedSeries = name;
            selectedSeason = '';
            filterAndRenderChannels();
        };
        frag.appendChild(button);
    });

    dom.categoryList.appendChild(frag);
}

// Seçili dizinin sezonlarını listeler
function renderSeasonsList() {
    dom.categoryList.innerHTML = '';
    const frag = document.createDocumentFragment();

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'w-full text-left text-sm text-[#89b4fa] hover:text-[#cdd6f4] flex items-center gap-2 py-2 px-1 mb-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa] rounded';
    backBtn.innerHTML = `← Diziler <span class="text-[#a6adc8]">(${escapeHtml(selectedSeries)})</span>`;
    backBtn.onclick = () => {
        selectedSeries = '';
        selectedSeason = '';
        filterAndRenderChannels();
    };
    frag.appendChild(backBtn);

    const seriesChannels = activeChannels.filter(ch =>
        ch.contentType === 'series' &&
        (ch.category || 'Diğer').trim() === selectedCategory &&
        (ch.seriesName || ch.title) === selectedSeries
    );

    if (!seriesChannels.length) {
        dom.channelCount.textContent = '0 Sezon';
        const empty = document.createElement('div');
        empty.className = 'text-center text-sm text-[#a6adc8] py-8';
        empty.textContent = 'Bu dizide bölüm yok.';
        frag.appendChild(empty);
        dom.categoryList.appendChild(frag);
        return;
    }

    const seasonCounts = new Map();
    seriesChannels.forEach(ch => {
        const key = (ch.season === null || ch.season === undefined) ? '__none__' : String(ch.season);
        seasonCounts.set(key, (seasonCounts.get(key) || 0) + 1);
    });
    const seasonKeys = Array.from(seasonCounts.keys()).sort((a, b) => {
        if (a === '__none__') return 1;
        if (b === '__none__') return -1;
        return Number(a) - Number(b);
    });
    dom.channelCount.textContent = `${seasonKeys.length} Sezon`;

    seasonKeys.forEach(key => {
        const count = seasonCounts.get(key);
        const label = key === '__none__' ? 'Bölümler' : `Sezon ${key}`;
        const episodesOfSeason = seriesChannels.filter(ch => {
            const chKey = (ch.season === null || ch.season === undefined) ? '__none__' : String(ch.season);
            return chKey === key;
        });
        const watchedCount = episodesOfSeason.filter(ch => isEpisodeWatched(ch)).length;
        const hasContinue = episodesOfSeason.some(ch => isContinueEpisode(ch));

        const button = document.createElement('button');
        button.type = 'button';
        button.title = label;
        button.setAttribute('aria-label', `${label}, ${count} bölüm${watchedCount ? `, ${watchedCount} izlendi` : ''}`);
        button.className = 'w-full text-left p-3 rounded bg-[#1e1e2e] hover:bg-[#313244] border transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa] ' +
            (hasContinue ? 'border-[#a6e3a1] hover:border-[#a6e3a1]' : 'border-[#313244] hover:border-[#89b4fa]');
        const statusLabel = hasContinue
            ? `<span class="text-[9px] font-bold text-[#11111b] bg-[#a6e3a1] px-1.5 py-0.5 rounded-full flex-shrink-0">▶ KALDIĞIN YER</span>`
            : (watchedCount > 0
                ? `<span class="text-[10px] text-[#a6adc8] flex-shrink-0">${watchedCount}/${count} izlendi</span>`
                : `<span class="text-[10px] bg-[#313244] px-2 py-1 rounded text-[#a6adc8] flex-shrink-0">${count} bölüm</span>`);
        button.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <span class="font-semibold text-[#cdd6f4] truncate">${escapeHtml(label)}</span>
                ${statusLabel}
            </div>
        `;
        button.onclick = () => {
            selectedSeason = key;
            filterAndRenderChannels();
        };
        frag.appendChild(button);
    });

    dom.categoryList.appendChild(frag);
}

function renderContentTypes() {
    dom.categoryList.innerHTML = '';
    if (!activeChannels.length) {
        dom.channelCount.textContent = '0 Kategori';
        dom.categoryList.innerHTML = '<div class="text-center text-sm text-[#a6adc8] py-8">Kayıtlı kanal yok.</div>';
        return;
    }

    const frag = document.createDocumentFragment();
    let visibleTypes = 0;

    CONTENT_TYPE_ORDER.forEach(type => {
        const count = activeChannels.filter(ch => ch.contentType === type).length;
        if (!count) return;
        visibleTypes++;

        const meta = CONTENT_TYPE_META[type];
        const button = document.createElement('button');
        button.type = 'button';
        button.title = meta.label;
        button.setAttribute('aria-label', `${meta.label}, ${count} kanal`);
        button.className = 'w-full text-left p-3 rounded bg-[#1e1e2e] hover:bg-[#313244] border border-[#313244] hover:border-[#89b4fa] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa]';
        button.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <span class="font-semibold text-[#cdd6f4] truncate flex items-center gap-2"><span aria-hidden="true">${meta.icon}</span>${escapeHtml(meta.label)}</span>
                <span class="text-[10px] bg-[#313244] px-2 py-1 rounded text-[#a6adc8]">${count} kanal</span>
            </div>
        `;
        button.onclick = () => {
            selectedContentType = type;
            selectedCategory = '';
            selectedSeries = '';
            selectedSeason = '';
            filterAndRenderChannels();
        };
        frag.appendChild(button);
    });

    dom.channelCount.textContent = `${visibleTypes} Tür`;
    dom.categoryList.appendChild(frag);
}

function renderCategories() {
    dom.categoryList.innerHTML = '';

    const frag = document.createDocumentFragment();

    // Üstte: içerik türleri ekranına dönüş
    const meta = CONTENT_TYPE_META[selectedContentType] || CONTENT_TYPE_META.other;
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'w-full text-left text-sm text-[#89b4fa] hover:text-[#cdd6f4] flex items-center gap-2 py-2 px-1 mb-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa] rounded';
    backBtn.innerHTML = `← İçerik Türleri <span class="text-[#a6adc8]">(${escapeHtml(meta.label)})</span>`;
    backBtn.onclick = () => {
        selectedContentType = '';
        selectedSeries = '';
        selectedSeason = '';
        filterAndRenderChannels();
    };
    frag.appendChild(backBtn);

    const typeChannels = activeChannels.filter(ch => ch.contentType === selectedContentType);

    if (!typeChannels.length) {
        dom.channelCount.textContent = '0 Kategori';
        const empty = document.createElement('div');
        empty.className = 'text-center text-sm text-[#a6adc8] py-8';
        empty.textContent = 'Bu türde kanal yok.';
        frag.appendChild(empty);
        dom.categoryList.appendChild(frag);
        return;
    }

    const categorySet = new Set();
    typeChannels.forEach(ch => categorySet.add((ch.category || 'Diğer').trim()));
    const categoryItems = Array.from(categorySet);
    dom.channelCount.textContent = `${categoryItems.length} Kategori`;

    categoryItems.forEach(cat => {
        const count = typeChannels.filter(ch => (ch.category || 'Diğer').trim() === cat).length;
        const button = document.createElement('button');
        button.type = 'button';
        button.title = cat;
        button.setAttribute('aria-label', `${cat} kategorisi, ${count} kanal`);
        button.className = 'w-full text-left p-3 rounded bg-[#1e1e2e] hover:bg-[#313244] border border-[#313244] hover:border-[#89b4fa] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa]';
        button.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <span class="font-semibold text-[#cdd6f4] truncate">${escapeHtml(cat)}</span>
                <span class="text-[10px] bg-[#313244] px-2 py-1 rounded text-[#a6adc8]">${count} kanal</span>
            </div>
        `;
        button.onclick = () => {
            selectedCategory = cat;
            selectedSeries = '';
            selectedSeason = '';
            filterAndRenderChannels();
        };
        frag.appendChild(button);
    });

    dom.categoryList.appendChild(frag);
}

function renderChannelList(channels) {
    dom.channelList.innerHTML = '';
    if (!channels.length) return dom.channelList.innerHTML = '<div class="text-center text-xs text-[#a6adc8] py-8">Bu filtrede kanal bulunamadı.</div>';

    const frag = document.createDocumentFragment();
    channels.forEach(ch => {
        const watched = isEpisodeWatched(ch);
        const isContinue = isContinueEpisode(ch);

        const button = document.createElement('button');
        button.type = 'button';
        button.className = "w-full p-2 rounded text-xs bg-[#1e1e2e] hover:bg-[#313244] hover:text-[#89b4fa] transition cursor-pointer flex items-center gap-2 border-l-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#89b4fa] " +
            (isContinue ? 'border-[#a6e3a1]' : (watched ? 'border-transparent opacity-70' : 'border-transparent'));
        button.title = ch.title;
        button.setAttribute('aria-label', `${ch.title} kanalını oynat${watched ? ' (izlendi)' : ''}${isContinue ? ' (kaldığın yer)' : ''}`);

        // Logo veya kırık logo durumunda baş harf placeholder'ı
        const initial = escapeHtml((ch.title || '?').trim().charAt(0).toUpperCase() || '?');
        const logoHtml = ch.logo
            ? `<img src="${escapeHtml(ch.logo)}" alt="" class="w-8 h-8 object-cover rounded bg-[#11111b] flex-shrink-0" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:this.dataset.ph,textContent:this.dataset.init}))" data-ph="w-8 h-8 rounded bg-[#313244] flex-shrink-0 flex items-center justify-center text-[#89b4fa] font-bold" data-init="${initial}">`
            : `<div class="w-8 h-8 rounded bg-[#313244] flex-shrink-0 flex items-center justify-center text-[#89b4fa] font-bold">${initial}</div>`;

        const typeMeta = CONTENT_TYPE_META[ch.contentType] || CONTENT_TYPE_META.other;
        let subtitle = ch.category;
        if (ch.contentType === 'series' && ch.episode !== null && ch.episode !== undefined) {
            subtitle = ch.season !== null && ch.season !== undefined
                ? `Sezon ${ch.season} • Bölüm ${ch.episode}`
                : `Bölüm ${ch.episode}`;
        }

        let watchedBadge = '';
        if (isContinue) {
            watchedBadge = `<span class="ml-auto flex-shrink-0 text-[9px] font-bold text-[#11111b] bg-[#a6e3a1] px-1.5 py-0.5 rounded-full whitespace-nowrap">▶ KALDIĞIN YER</span>`;
        } else if (watched) {
            watchedBadge = `<span class="ml-auto flex-shrink-0 text-[#a6e3a1]" title="İzlendi" aria-hidden="true">✓</span>`;
        }

        button.innerHTML = `${logoHtml}<div class="min-w-0 flex-1 flex flex-col gap-0.5"><span class="font-semibold text-[#cdd6f4] truncate">${escapeHtml(ch.title)}</span><span class="text-[10px] text-[#a6adc8] truncate flex items-center gap-1"><span aria-hidden="true">${typeMeta.icon}</span>${escapeHtml(subtitle)}</span></div>${watchedBadge}`;
        button.addEventListener('click', () => {
            playStream(ch);
            if (window.innerWidth < 768) {
                toggleSidebar('right');
            }
        });
        frag.appendChild(button);
    });
    dom.channelList.appendChild(frag);
}

// --- OYNATICI VE YAYIN BAŞLATMA (CHROMECAST DESTEKLİ) ---
function playStream(channel, restartCount = 0) {
    const MAX_FULL_RESTART = 2;
    const MAX_RECOVERY_ATTEMPTS = 4;
    const RECOVERY_WINDOW_MS = 8000;
    // Karşılama ekranını gizle
    const welcomeScreen = document.getElementById('welcome-screen');
    if (welcomeScreen) welcomeScreen.classList.add('hidden');
    dom.currentStreamTitle.textContent = `${channel.category} > ${channel.title}`;
    showPlayerOverlay('Yayın hazırlanıyor…', {
        image: channel.logo || '',
        subtitle: channel.category || 'IPTV'
    });

    // Dizi bölümüyse "izlendi" olarak işaretle ve bölüm listesindeki rozetleri güncelle
    if (restartCount === 0) {
        markEpisodeWatched(channel);
    }

    let url = (channel.url || '').trim();
    if (!url) return showToast('Bu kanalın oynatma URLsi yok.', true);

    if (url.endsWith('.ts')) {
        url = url.replace(/\.ts$/, '.m3u8');
    }

    // 1. CHROMECAST YÖNLENDİRMESİ
    if (window.cast && window.cast.framework) {
        const castContext = cast.framework.CastContext.getInstance();
        const castSession = castContext.getCurrentSession();

        if (castSession) {
            dom.videoPlayer.pause();

            const isHls = /\.m3u8($|\?)/i.test(url) || /m3u8/i.test(url);
            const isMp4 = /\.(mp4|m4v|mov)($|\?)/i.test(url);
            const contentType = isHls ? 'application/vnd.apple.mpegurl' : isMp4 ? 'video/mp4' : 'video/mp2t';
            const streamType = isHls ? chrome.cast.media.StreamType.LIVE : chrome.cast.media.StreamType.BUFFERED;

            const mediaInfo = new chrome.cast.media.MediaInfo(url, contentType);
            mediaInfo.streamType = streamType;
            mediaInfo.metadata = new chrome.cast.media.GenericMediaMetadata();
            mediaInfo.metadata.metadataType = chrome.cast.media.MetadataType.GENERIC;
            mediaInfo.metadata.title = channel.title || 'IPTV Yayın';
            mediaInfo.metadata.subtitle = channel.category || 'IPTV';

            if (channel.logo) {
                mediaInfo.metadata.images = [{ url: channel.logo }];
            }

            const request = new chrome.cast.media.LoadRequest(mediaInfo);
            request.autoplay = true;
            request.currentTime = 0;

            castSession.loadMedia(request).then(
                () => {
                    showPlayerOverlay('Yayını TV\'de İzleyin', {
                        isError: false,
                        showSpinner: false,
                        image: channel.logo || '',
                        subtitle: channel.category || 'IPTV',
                        variant: 'active'
                    });

                    const mediaSession = getCastMediaSession();
                    bindCastMediaSessionListeners(mediaSession);
                    startCastStatusPolling();
                    setTimeout(() => updateCastControls(), 400);
                    setTimeout(() => updateCastControls(), 1800);
                    showToast('Yayın Chromecast ekranında başlatıldı!');
                },
                (errorCode) => {
                    console.error('Chromecast Hatası:', errorCode);
                    showPlayerOverlay('Chromecast’e aktarım yapılamadı.', {
                        isError: true,
                        image: channel.logo || '',
                        subtitle: channel.category || 'IPTV'
                    });
                    showToast('Yayın başlatılamadı. URL erişilebilir mi ve format destekleniyor mu?', true);
                }
            );
            return;
        }
    }

    // 2. YEREL BİLGİSAYAR OYNATICISI (Chromecast bağlı değilse)
    const directVideoFormat = /\.(mp4|m4v|mov|mkv|avi|webm|flv)($|\?)/i.test(url);
    const isHls = !directVideoFormat;

    dom.videoPlayer.pause();
    dom.videoPlayer.removeAttribute('src');

    if (hlsPlayer) {
        hlsPlayer.destroy();
    }
    initPlayer();

    let recoverDecodingErrorDate = null;
    let recoverSwapAudioCodecDate = null;
    let recoveryAttempts = 0;
    let recoveryWindowStart = null;

    if (isHls && Hls.isSupported()) {
        hlsPlayer.loadSource(url);
        hlsPlayer.on(Hls.Events.MANIFEST_PARSED, () => {
            hidePlayerOverlay();
            recoverDecodingErrorDate = null;
            recoverSwapAudioCodecDate = null;
            dom.videoPlayer.play().catch(e => console.warn(e));
        });
        hlsPlayer.on(Hls.Events.ERROR, (event, data) => {
            if (!data || !data.fatal) return;

            const details = data.details || data.reason || '';
            const isCodecIssue = playbackErrorUtils?.isCodecRelatedError(details) || playbackErrorUtils?.isCodecRelatedError(data.mimeType || '');

            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                console.error('Ağ/CORS hatası:', data);
                showPlayerOverlay('Yayın yüklenemedi.', {
                    isError: true,
                    image: channel.logo || '',
                    subtitle: channel.category || 'IPTV'
                });
                showToast('Yayın reddedildi (muhtemelen CORS veya sunucu engeli).', true);
                hlsPlayer.destroy();
                return;
            }

            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                if (isCodecIssue) {
                    console.warn('Codec ile ilgili hatâ, oynatıcıyı anında kapatmak yerine kısa süre deneme sürdürülüyor:', data);
                }

                const now = Date.now();
                if (!recoveryWindowStart) recoveryWindowStart = now;
                if (now - recoveryWindowStart <= RECOVERY_WINDOW_MS) {
                    recoveryAttempts += 1;
                } else {
                    recoveryAttempts = 0;
                    recoveryWindowStart = now;
                    recoveryAttempts += 1;
                }

                if (isCodecIssue && recoveryAttempts <= MAX_RECOVERY_ATTEMPTS) {
                    if (!recoverDecodingErrorDate || (now - recoverDecodingErrorDate) > 3000) {
                        recoverDecodingErrorDate = now;
                        console.warn('Medya hatası: recoverMediaError deneniyor', data);
                        hlsPlayer.recoverMediaError();
                    } else if (!recoverSwapAudioCodecDate || (now - recoverSwapAudioCodecDate) > 3000) {
                        recoverSwapAudioCodecDate = now;
                        console.warn('Medya hatası tekrarlandı: ses codec değiştiriliyor', data);
                        hlsPlayer.swapAudioCodec();
                        hlsPlayer.recoverMediaError();
                    }
                    return;
                }

                if (restartCount < MAX_FULL_RESTART) {
                    console.warn(`Medya hatası çözülemedi, oynatıcı sıfırdan başlatılıyor (deneme ${restartCount + 1}/${MAX_FULL_RESTART})`, data);
                    showToast('Yayın yeniden başlatılıyor…');
                    hlsPlayer.destroy();
                    hlsPlayer = null;
                    playStream(channel, restartCount + 1);
                    return;
                }

                console.error('Medya hatası çözülemedi, oynatıcı durduruluyor:', data);
                showPlayerOverlay('Yayın sürekli hata veriyor.', {
                    isError: true,
                    image: channel.logo || '',
                    subtitle: channel.category || 'IPTV'
                });
                showToast('Yayın kararsız (codec sorunu olabilir), lütfen tekrar deneyin.', true);
                hlsPlayer.destroy();
                return;
            }

            hlsPlayer.destroy();
        });
    } else {
        dom.videoPlayer.src = url;
        dom.videoPlayer.play()
            .then(() => hidePlayerOverlay())
            .catch(() => {
                showPlayerOverlay('Bu format oynatılamıyor.', {
                    isError: true,
                    image: channel.logo || '',
                    subtitle: channel.category || 'IPTV'
                });
                showToast('Desteklenmeyen format veya CORS engeli.', true);
            });
    }
}

function updateSaveButtonState() {
    dom.btnAddPlaylist.disabled = !(dom.playlistFile.files[0] || dom.playlistUrl.value.trim());
}

function setupEventListeners() {
    dom.playlistFile.addEventListener('change', (e) => {
        if (e.target.files[0] && !dom.playlistName.value.trim()) dom.playlistName.value = e.target.files[0].name.replace(/\.[^/.]+$/, '');
        updateSaveButtonState();
    });
    dom.playlistUrl.addEventListener('input', updateSaveButtonState);
}

// --- YENİ MOBİL UYUMLU SİDEBAR KONTROLLERİ ---
function toggleSidebar(side) {
    const isMobile = window.innerWidth < 768;

    if (side === 'left') {
        const isClosed = dom.leftSidebar.classList.contains('-translate-x-full') || dom.leftSidebar.classList.contains('md:-ml-[320px]');
        if (isClosed) {
            dom.leftSidebar.classList.remove('-translate-x-full', 'md:-ml-[320px]');
            if (isMobile) {
                dom.rightSidebar.classList.add('translate-x-full');
                dom.mobileBackdrop?.classList.remove('hidden');
            }
        } else {
            dom.leftSidebar.classList.add('-translate-x-full');
            if (!isMobile) dom.leftSidebar.classList.add('md:-ml-[320px]');
            if (isMobile) dom.mobileBackdrop?.classList.add('hidden');
        }
    } else {
        const isClosed = dom.rightSidebar.classList.contains('translate-x-full') || dom.rightSidebar.classList.contains('md:-mr-[320px]');
        if (isClosed) {
            dom.rightSidebar.classList.remove('translate-x-full', 'md:-mr-[320px]');
            if (isMobile) {
                dom.leftSidebar.classList.add('-translate-x-full');
                dom.mobileBackdrop?.classList.remove('hidden');
            }
        } else {
            dom.rightSidebar.classList.add('translate-x-full');
            if (!isMobile) dom.rightSidebar.classList.add('md:-mr-[320px]');
            if (isMobile) dom.mobileBackdrop?.classList.add('hidden');
        }
    }
}

function updateLayout() {
    if (window.innerWidth >= 768) {
        dom.mobileBackdrop?.classList.add('hidden');
        dom.leftSidebar?.classList.remove('-translate-x-full');
        dom.rightSidebar?.classList.remove('-translate-x-full');
    } else {
        dom.leftSidebar?.classList.add('-translate-x-full');
        dom.rightSidebar?.classList.add('translate-x-full');
        dom.leftSidebar?.classList.remove('md:-ml-[320px]');
        dom.rightSidebar?.classList.remove('md:-mr-[320px]');
    }
}

function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => { clearTimeout(timeout); func(...args); };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

dom.btnToggleLeft.addEventListener('click', () => toggleSidebar('left'));
dom.btnToggleRight.addEventListener('click', () => toggleSidebar('right'));

dom.mobileBackdrop?.addEventListener('click', () => {
    if (window.innerWidth < 768) {
        dom.leftSidebar.classList.add('-translate-x-full');
        dom.rightSidebar.classList.add('translate-x-full');
        dom.mobileBackdrop.classList.add('hidden');
    }
});

// Cihaz boyutu değiştiğinde durumları sıfırla (Sadece genişlik değişirse)
let lastWidth = window.innerWidth;
window.addEventListener('resize', () => {
    if (window.innerWidth !== lastWidth) {
        lastWidth = window.innerWidth;
        updateLayout();
    }
});