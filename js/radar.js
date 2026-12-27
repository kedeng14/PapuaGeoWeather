// =========================================================================
// PapuaGeoWeather — Modul Satelit Himawari (BMKG INA-SIAM) & Radar Cuaca BMKG
// Fitur: Jam Server BMKG, Anti-CORS Image Probe, WMS SIDARMA CMAX_dBZ (6 Frame / 1 Jam),
//        Mode Hemat Tab-Return, Cek Otomatis 3 Menit, & Dock Legenda Dinamis
// =========================================================================

const RADAR_CHECK_INTERVAL_MS = 3 * 60 * 1000;      // Cek citra baru tiap 3 menit saat tab aktif
const RADAR_TAB_RETURN_COOLDOWN_MS = 2 * 60 * 1000; // Minimal 2 menit sejak cek terakhir saat kembali ke tab
const BMKG_TIME_API_URL = 'https://www.bmkg.go.id/api/time';
const BMKG_RADAR_WMS_URL = 'https://www.bmkg.go.id/cuaca/radar/wms';
const BMKG_RADAR_FRAME_COUNT = 6;                   // 6 frame x 10 menit = rentang 1 jam terakhir

// BBOX EPSG:3857 area Sentani/Jayapura untuk uji ketersediaan layer WMS BMKG
const BMKG_RADAR_PROBE_BBOX = '15615167.034322088,-313086.06785608083,15654303.392804097,-273950.10917407166';

const radarState = {
  initialized: false,
  himawariEnabled: false,
  rainEnabled: false,
  himawariOpacity: 0.65,
  rainOpacity: 0.80,
  himawariLayer: null,
  himawariTs: '',
  himawariTimeText: 'Belum dimuat',
  rainFrames: [],
  rainLatestTs: '',
  rainIndex: 0,
  rainLayer: null,
  rainTimer: null,
  rainTimeText: 'Belum dimuat',
  legendExpanded: true,
  autoRefreshTimer: null,
  lastCheckedAt: 0,
  isRefreshing: false
};

// Cek apakah salah satu overlay awan/hujan sedang menyala
// Dipakai oleh app.js untuk menipiskan isi poligon cuaca agar tidak keruh
function isRadarOverlayActive() {
  return Boolean(radarState.himawariEnabled || radarState.rainEnabled);
}

function formatRadarWit(dateObj) {
  if (!dateObj || Number.isNaN(dateObj.getTime())) return '--:-- WIT';
  return dateObj.toLocaleString('id-ID', {
    timeZone: 'Asia/Jayapura',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  }) + ' WIT';
}

function formatUtcTimestamp10Min(dateObj) {
  const yyyy = dateObj.getUTCFullYear();
  const mm = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dateObj.getUTCDate()).padStart(2, '0');
  const hh = String(dateObj.getUTCHours()).padStart(2, '0');
  const min = String(dateObj.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}${mm}${dd}${hh}${min}`;
}

function notifyMapPolygonRefresh() {
  if (typeof renderBoundariesLayer === 'function') renderBoundariesLayer();
  if (typeof renderDistrictPolygonsLayer === 'function') renderDistrictPolygonsLayer();
}

// Ambil waktu UTC resmi dari server BMKG agar kebal terhadap jam perangkat yang meleset
async function getBmkgServerNowMs() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(BMKG_TIME_API_URL, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const ms = data?.time ? new Date(data.time).getTime() : NaN;
    if (!Number.isNaN(ms)) return ms;
  } catch (err) {
    // Fallback ke jam browser lokal
  }
  return Date.now();
}

function probeTileImage(url, timeoutMs = 4500) {
  return new Promise((resolve) => {
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    img.onload = () => finish(img.naturalWidth > 0 && img.naturalHeight > 0);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

// =========================================================================
// 1. SATELIT HIMAWARI (BMKG INA-SIAM) — ANTI-CORS IMAGE PROBE
// =========================================================================
async function findLatestHimawariTimestamp(nowMs) {
  const candidates = [];

  for (let backMin = 0; backMin <= 120; backMin += 10) {
    const d = new Date(nowMs - backMin * 60000);
    d.setUTCMinutes(Math.floor(d.getUTCMinutes() / 10) * 10, 0, 0);
    const ts = formatUtcTimestamp10Min(d);

    candidates.push({
      ts,
      dateObj: d,
      testUrl: `https://inasiam.bmkg.go.id/api/tilerv3/tiles/himawari:ir_ct:output=shaded:modelrun=${ts}:validtime=${ts}/8/228/126`
    });
  }

  for (let i = 0; i < candidates.length; i += 3) {
    const batch = candidates.slice(i, i + 3);
    const results = await Promise.all(batch.map((c) => probeTileImage(c.testUrl)));
    const okIdx = results.findIndex(Boolean);
    if (okIdx !== -1) {
      return batch[okIdx];
    }
  }
  return null;
}

async function updateHimawariLayer(force = false, serverNowMs = null) {
  if (!radarState.himawariEnabled && !force) return;
  if (!radarState.himawariLayer) return;

  if (force || !radarState.himawariTs) {
    radarState.himawariTimeText = 'Mencari citra terbaru...';
    syncRadarUI();
  }

  radarState.lastCheckedAt = Date.now();
  const baseNowMs = serverNowMs ?? await getBmkgServerNowMs();

  const found = await findLatestHimawariTimestamp(baseNowMs);
  if (!found) {
    radarState.himawariTimeText = 'Citra BMKG belum tersedia';
    syncRadarUI();
    return;
  }

  if (found.ts !== radarState.himawariTs || force) {
    radarState.himawariTs = found.ts;
    const tileUrl = `https://inasiam.bmkg.go.id/api/tilerv3/tiles/himawari:ir_ct:output=shaded:modelrun=${found.ts}:validtime=${found.ts}/{z}/{x}/{y}`;
    radarState.himawariLayer.setUrl(tileUrl);
  }

  radarState.himawariTimeText = formatRadarWit(found.dateObj);
  syncRadarUI();
}

// =========================================================================
// 2. RADAR CUACA BMKG (SIDARMA WMS CMAX_dBZ) + ANIMASI 1 JAM (6 FRAME)
// =========================================================================
function buildBmkgRadarProbeUrl(layerName) {
  return `${BMKG_RADAR_WMS_URL}?service=WMS&request=GetMap&layers=${encodeURIComponent(layerName)}&styles=CMAX_dBZ&format=image%2Fpng&transparent=true&version=1.1.1&width=256&height=256&srs=EPSG%3A3857&bbox=${BMKG_RADAR_PROBE_BBOX}`;
}

async function findLatestBmkgRadarTimestamp(nowMs) {
  const candidates = [];

  for (let backMin = 0; backMin <= 120; backMin += 10) {
    const d = new Date(nowMs - backMin * 60000);
    d.setUTCMinutes(Math.floor(d.getUTCMinutes() / 10) * 10, 0, 0);
    const ts = formatUtcTimestamp10Min(d);
    const layerName = `sidarma_mosaic_cmax:Indonesia_${ts}`;

    candidates.push({
      ts,
      dateObj: d,
      layerName,
      testUrl: buildBmkgRadarProbeUrl(layerName)
    });
  }

  for (let i = 0; i < candidates.length; i += 3) {
    const batch = candidates.slice(i, i + 3);
    const results = await Promise.all(batch.map((c) => probeTileImage(c.testUrl, 5000)));
    const okIdx = results.findIndex(Boolean);
    if (okIdx !== -1) {
      return batch[okIdx];
    }
  }
  return null;
}

function stopRainAnimation() {
  if (radarState.rainTimer) {
    clearInterval(radarState.rainTimer);
    radarState.rainTimer = null;
  }
  syncRadarUI();
}

function showRainFrame(idx) {
  if (!radarState.rainFrames.length || typeof map === 'undefined' || !map) return;
  radarState.rainIndex = (idx + radarState.rainFrames.length) % radarState.rainFrames.length;
  const frame = radarState.rainFrames[radarState.rainIndex];

  if (!radarState.rainLayer) {
    radarState.rainLayer = L.tileLayer.wms(BMKG_RADAR_WMS_URL, {
      layers: frame.layerName,
      styles: 'CMAX_dBZ',
      format: 'image/png',
      transparent: true,
      version: '1.1.1',
      pane: 'hujanPane',
      opacity: radarState.rainOpacity,
      attribution: 'Radar Cuaca: BMKG (SIDARMA)'
    });
    if (radarState.rainEnabled) radarState.rainLayer.addTo(map);
  } else {
    radarState.rainLayer.setParams({ layers: frame.layerName }, false);
    if (radarState.rainEnabled && !map.hasLayer(radarState.rainLayer)) {
      radarState.rainLayer.addTo(map);
    }
  }

  radarState.rainTimeText = formatRadarWit(frame.dateObj);
  syncRadarUI();
}

async function updateBmkgRadarLayer(force = false, serverNowMs = null) {
  if (!radarState.rainEnabled && !force) return;

  if (force || !radarState.rainFrames.length) {
    radarState.rainTimeText = 'Memuat radar BMKG...';
    syncRadarUI();
  }

  radarState.lastCheckedAt = Date.now();
  const baseNowMs = serverNowMs ?? await getBmkgServerNowMs();

  const latest = await findLatestBmkgRadarTimestamp(baseNowMs);
  if (!latest) {
    radarState.rainFrames = [];
    radarState.rainLatestTs = '';
    radarState.rainTimeText = 'Radar BMKG belum tersedia';
    syncRadarUI();
    return;
  }

  // Jika bukan refresh paksa dan timestamp terbaru belum berubah, biarkan posisi slider/tile tetap
  if (!force && radarState.rainFrames.length > 0 && latest.ts === radarState.rainLatestTs) {
    return;
  }

  // Susun 6 frame berurutan dari 50 menit lalu hingga citra terbaru (rentang 1 jam)
  const frames = [];
  for (let i = BMKG_RADAR_FRAME_COUNT - 1; i >= 0; i--) {
    const d = new Date(latest.dateObj.getTime() - i * 10 * 60000);
    const ts = formatUtcTimestamp10Min(d);
    frames.push({
      ts,
      dateObj: d,
      layerName: `sidarma_mosaic_cmax:Indonesia_${ts}`
    });
  }

  radarState.rainFrames = frames;
  radarState.rainLatestTs = latest.ts;
  showRainFrame(frames.length - 1);
}

function toggleRainPlay() {
  if (!radarState.rainEnabled) {
    setRainEnabled(true);
  }
  if (!radarState.rainFrames.length) return;

  if (radarState.rainTimer) {
    stopRainAnimation();
  } else {
    radarState.rainTimer = setInterval(() => {
      showRainFrame(radarState.rainIndex + 1);
    }, 900);
    syncRadarUI();
  }
}

// =========================================================================
// 3. KONTROL AKTIVASI LAYER & TRANSPARANSI
// =========================================================================
function setHimawariEnabled(enabled) {
  if (typeof map === 'undefined' || !map) return;
  radarState.himawariEnabled = Boolean(enabled);

  if (radarState.himawariEnabled) {
    if (!map.hasLayer(radarState.himawariLayer)) {
      radarState.himawariLayer.addTo(map);
    }
    const isStale = Date.now() - radarState.lastCheckedAt >= RADAR_CHECK_INTERVAL_MS;
    if (!radarState.himawariTs || isStale) {
      updateHimawariLayer(true);
    }
  } else {
    if (radarState.himawariLayer && map.hasLayer(radarState.himawariLayer)) {
      map.removeLayer(radarState.himawariLayer);
    }
  }

  notifyMapPolygonRefresh();
  syncRadarUI();
}

function setRainEnabled(enabled) {
  if (typeof map === 'undefined' || !map) return;
  radarState.rainEnabled = Boolean(enabled);

  if (radarState.rainEnabled) {
    if (radarState.rainLayer && !map.hasLayer(radarState.rainLayer)) {
      radarState.rainLayer.addTo(map);
    }
    const isStale = Date.now() - radarState.lastCheckedAt >= RADAR_CHECK_INTERVAL_MS;
    if (!radarState.rainFrames.length || isStale) {
      updateBmkgRadarLayer(true);
    }
  } else {
    stopRainAnimation();
    if (radarState.rainLayer && map.hasLayer(radarState.rainLayer)) {
      map.removeLayer(radarState.rainLayer);
    }
  }

  notifyMapPolygonRefresh();
  syncRadarUI();
}

function toggleQuickRadarShortcut() {
  if (isRadarOverlayActive()) {
    setHimawariEnabled(false);
    setRainEnabled(false);
    if (typeof showToast === 'function') {
      showToast('Lapisan Satelit Himawari & Radar Hujan BMKG dimatikan.', 'info');
    }
  } else {
    setHimawariEnabled(true);
    setRainEnabled(true);
    if (typeof showToast === 'function') {
      showToast('Satelit Himawari & Radar Hujan BMKG (SIDARMA) aktif.', 'info');
    }
  }
}

function setHimawariOpacity(val) {
  radarState.himawariOpacity = Number(val);
  if (radarState.himawariLayer) radarState.himawariLayer.setOpacity(radarState.himawariOpacity);
  syncRadarUI();
}

function setRainOpacity(val) {
  radarState.rainOpacity = Number(val);
  if (radarState.rainLayer) radarState.rainLayer.setOpacity(radarState.rainOpacity);
  syncRadarUI();
}

// =========================================================================
// 4. FLOATING DOCK ANIMASI & LEGENDA DINAMIS (MUNCUL SAAT LAYER AKTIF)
// =========================================================================
function createRadarDockElement() {
  if (document.getElementById('radarFloatingDock')) return;

  const dock = document.createElement('div');
  dock.id = 'radarFloatingDock';
  dock.className = 'hidden fixed bottom-12 sm:bottom-11 left-1/2 -translate-x-1/2 z-[415] w-[calc(100%-24px)] max-w-md rounded-2xl bg-white/95 dark:bg-slate-900/95 border border-slate-200/90 dark:border-slate-700/80 shadow-xl backdrop-blur-md p-2.5 text-slate-800 dark:text-slate-100 space-y-2 transition-all';

  dock.innerHTML = `
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5 flex-wrap">
        <button id="dockBtnHimawari" type="button"
          class="px-2 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer">
          Awan Himawari
        </button>
        <button id="dockBtnRain" type="button"
          class="px-2 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer">
          Radar BMKG
        </button>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button id="dockBtnLegendToggle" type="button" title="Tampilkan/Sembunyikan Legenda"
          class="px-2 py-1 rounded-lg text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer">
          Legenda
        </button>
        <button id="dockBtnCloseRadar" type="button" aria-label="Matikan Satelit dan Radar"
          class="p-1 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer">
          <i data-lucide="x" aria-hidden="true" class="w-3.5 h-3.5"></i>
        </button>
      </div>
    </div>

    <!-- Bar Animasi Radar Cuaca BMKG (6 Frame / 1 Jam Terakhir) -->
    <div id="dockRainControls" class="hidden pt-1.5 border-t border-slate-200/80 dark:border-slate-700/70 space-y-1">
      <div class="flex items-center justify-between text-[10px]">
        <span class="font-semibold text-sky-700 dark:text-sky-300">Radar Hujan BMKG (1 Jam)</span>
        <span id="dockRainTimeText" class="font-mono text-slate-600 dark:text-slate-300">Memuat...</span>
      </div>
      <div class="flex items-center gap-1.5">
        <button id="dockBtnPrev" type="button" aria-label="Frame sebelumnya"
          class="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-xs font-bold cursor-pointer">‹</button>
        <button id="dockBtnPlay" type="button" aria-label="Putar animasi hujan"
          class="w-7 h-7 rounded-lg bg-teal-600 hover:bg-teal-700 text-white flex items-center justify-center text-[11px] font-bold cursor-pointer">▶</button>
        <button id="dockBtnNext" type="button" aria-label="Frame berikutnya"
          class="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-xs font-bold cursor-pointer">›</button>
        <input id="dockRainSlider" type="range" min="0" max="0" value="0" aria-label="Linimasa Radar Hujan BMKG"
          class="flex-1 accent-teal-600 cursor-pointer" />
      </div>
    </div>

    <!-- Info Waktu Himawari (tampil saat Awan Himawari aktif) -->
    <div id="dockHimawariInfo" class="hidden flex items-center justify-between text-[10px] pt-1 border-t border-slate-200/80 dark:border-slate-700/70">
      <span class="font-semibold text-indigo-700 dark:text-indigo-300">Satelit Himawari IR (BMKG)</span>
      <span id="dockHimawariTimeText" class="font-mono text-slate-600 dark:text-slate-300">Mencari...</span>
    </div>

    <!-- Legenda Warna Ringkas (Sesuai Skala Resmi BMKG) -->
    <div id="dockLegendSection" class="pt-1.5 border-t border-slate-200/80 dark:border-slate-700/70 space-y-1.5">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div id="dockLegendHimawari" class="space-y-1">
          <div class="flex items-center justify-between text-[9.5px] font-semibold text-slate-600 dark:text-slate-300">
            <span>Puncak Awan (IR)</span>
            <span class="font-mono">-60°C → 21°C</span>
          </div>
          <div class="h-2 rounded-full" style="background: linear-gradient(to right, #5b0e7d, #d90429, #f77f00, #fcbf49, #2ec4b6, #64748b);"></div>
        </div>
        <div id="dockLegendRain" class="space-y-1">
          <div class="flex items-center justify-between text-[9.5px] font-semibold text-slate-600 dark:text-slate-300">
            <span>Hujan (CMAX dBZ)</span>
            <span>S. Ringan → S. Lebat</span>
          </div>
          <div class="h-2 rounded-full" style="background: linear-gradient(to right, #38bdf8, #22c55e, #facc15, #f97316, #dc2626, #a21caf);"></div>
        </div>
      </div>
      <p class="text-[9px] text-slate-500 dark:text-slate-400 text-right leading-none">
        Sumber Citra Satelit &amp; Radar: <strong>BMKG (INA-SIAM &amp; SIDARMA)</strong>
      </p>
    </div>
  `;

  document.body.appendChild(dock);

  // Event listener di dalam dock
  document.getElementById('dockBtnHimawari').addEventListener('click', () => {
    setHimawariEnabled(!radarState.himawariEnabled);
  });
  document.getElementById('dockBtnRain').addEventListener('click', () => {
    setRainEnabled(!radarState.rainEnabled);
  });
  document.getElementById('dockBtnLegendToggle').addEventListener('click', () => {
    radarState.legendExpanded = !radarState.legendExpanded;
    syncRadarUI();
  });
  document.getElementById('dockBtnCloseRadar').addEventListener('click', () => {
    setHimawariEnabled(false);
    setRainEnabled(false);
  });
  document.getElementById('dockBtnPrev').addEventListener('click', () => {
    stopRainAnimation();
    showRainFrame(radarState.rainIndex - 1);
  });
  document.getElementById('dockBtnNext').addEventListener('click', () => {
    stopRainAnimation();
    showRainFrame(radarState.rainIndex + 1);
  });
  document.getElementById('dockBtnPlay').addEventListener('click', toggleRainPlay);
  document.getElementById('dockRainSlider').addEventListener('input', (e) => {
    stopRainAnimation();
    showRainFrame(parseInt(e.target.value, 10));
  });

  if (typeof refreshIcons === 'function') refreshIcons();
}

// =========================================================================
// 5. SINKRONISASI UI (TOMBOL PINTASAN, MENU LAYERS & DOCK)
// =========================================================================
function syncRadarUI() {
  const anyActive = isRadarOverlayActive();

  // 1. Tombol pintasan 1-klik di kanan bawah
  const quickBtn = document.getElementById('btnQuickRadar');
  if (quickBtn) {
    quickBtn.setAttribute('aria-pressed', String(anyActive));
    quickBtn.classList.toggle('bg-teal-600', anyActive);
    quickBtn.classList.toggle('text-white', anyActive);
    quickBtn.classList.toggle('border-teal-500', anyActive);
    quickBtn.classList.toggle('hover:bg-teal-700', anyActive);
  }

  // 2. Checkbox & Slider di dalam Menu Layers (#layerPopover)
  const cbHim = document.getElementById('toggleLayerHimawari');
  if (cbHim) cbHim.checked = radarState.himawariEnabled;

  const cbRain = document.getElementById('toggleLayerRainViewer');
  if (cbRain) cbRain.checked = radarState.rainEnabled;

  const valHim = document.getElementById('valOpacityHimawari');
  if (valHim) valHim.textContent = `${Math.round(radarState.himawariOpacity * 100)}%`;

  const valRain = document.getElementById('valOpacityRainViewer');
  if (valRain) valRain.textContent = `${Math.round(radarState.rainOpacity * 100)}%`;

  const sliderHimWrap = document.getElementById('himawariOpacityWrap');
  if (sliderHimWrap) sliderHimWrap.classList.toggle('hidden', !radarState.himawariEnabled);

  const sliderRainWrap = document.getElementById('rainOpacityWrap');
  if (sliderRainWrap) sliderRainWrap.classList.toggle('hidden', !radarState.rainEnabled);

  // 3. Floating Dock Animasi & Legenda
  const dock = document.getElementById('radarFloatingDock');
  if (!dock) return;
  dock.classList.toggle('hidden', !anyActive);

  const btnHim = document.getElementById('dockBtnHimawari');
  if (btnHim) {
    btnHim.className = radarState.himawariEnabled
      ? 'px-2 py-1 rounded-lg text-[10px] font-bold border border-indigo-600 bg-indigo-600 text-white transition cursor-pointer'
      : 'px-2 py-1 rounded-lg text-[10px] font-bold border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 transition cursor-pointer';
  }

  const btnRain = document.getElementById('dockBtnRain');
  if (btnRain) {
    btnRain.className = radarState.rainEnabled
      ? 'px-2 py-1 rounded-lg text-[10px] font-bold border border-sky-600 bg-sky-600 text-white transition cursor-pointer'
      : 'px-2 py-1 rounded-lg text-[10px] font-bold border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 transition cursor-pointer';
  }

  document.getElementById('dockHimawariInfo')?.classList.toggle('hidden', !radarState.himawariEnabled);
  document.getElementById('dockRainControls')?.classList.toggle('hidden', !radarState.rainEnabled);

  const himTimeEl = document.getElementById('dockHimawariTimeText');
  if (himTimeEl) himTimeEl.textContent = radarState.himawariTimeText;

  const rainTimeEl = document.getElementById('dockRainTimeText');
  if (rainTimeEl) rainTimeEl.textContent = radarState.rainTimeText;

  const playBtn = document.getElementById('dockBtnPlay');
  if (playBtn) {
    playBtn.textContent = radarState.rainTimer ? '⏸' : '▶';
    playBtn.setAttribute('aria-label', radarState.rainTimer ? 'Jeda animasi hujan' : 'Putar animasi hujan');
  }

  const slider = document.getElementById('dockRainSlider');
  if (slider) {
    slider.min = 0;
    slider.max = Math.max(0, radarState.rainFrames.length - 1);
    slider.value = radarState.rainIndex;
  }

  const legendSec = document.getElementById('dockLegendSection');
  if (legendSec) {
    legendSec.classList.toggle('hidden', !radarState.legendExpanded);
    document.getElementById('dockLegendHimawari')?.classList.toggle('hidden', !radarState.himawariEnabled);
    document.getElementById('dockLegendRain')?.classList.toggle('hidden', !radarState.rainEnabled);
  }
}

// =========================================================================
// 6. INISIALISASI, AUTO-CHECK 3 MENIT & MODE HEMAT TAB-RETURN
// =========================================================================
async function refreshPapuaRadar(force = false) {
  if (radarState.isRefreshing && !force) return;
  if (!radarState.himawariEnabled && !radarState.rainEnabled) return;

  radarState.isRefreshing = true;
  try {
    const serverNowMs = await getBmkgServerNowMs();
    const tasks = [];
    if (radarState.himawariEnabled) tasks.push(updateHimawariLayer(force, serverNowMs));
    if (radarState.rainEnabled) tasks.push(updateBmkgRadarLayer(force, serverNowMs));
    if (tasks.length) await Promise.all(tasks);
  } finally {
    radarState.isRefreshing = false;
  }
}

function initPapuaRadar() {
  if (radarState.initialized || typeof map === 'undefined' || !map) return;
  radarState.initialized = true;

  // Buat pane khusus di bawah batas wilayah (400) dan distrik (435)
  if (!map.getPane('satelitPane')) {
    map.createPane('satelitPane').style.zIndex = 350;
  }
  if (!map.getPane('hujanPane')) {
    map.createPane('hujanPane').style.zIndex = 360;
  }

  // Siapkan layer Himawari (belum ditambahkan ke map karena mati default)
  radarState.himawariLayer = L.tileLayer('', {
    pane: 'satelitPane',
    opacity: radarState.himawariOpacity,
    maxNativeZoom: 8,
    attribution: 'Satelit: BMKG (INA-SIAM)'
  });

  createRadarDockElement();

  // Sambungkan tombol & kontrol dari index.html
  document.getElementById('btnQuickRadar')?.addEventListener('click', toggleQuickRadarShortcut);
  document.getElementById('toggleLayerHimawari')?.addEventListener('change', (e) => {
    setHimawariEnabled(e.target.checked);
  });
  document.getElementById('toggleLayerRainViewer')?.addEventListener('change', (e) => {
    setRainEnabled(e.target.checked);
  });
  document.getElementById('opacityHimawari')?.addEventListener('input', (e) => {
    setHimawariOpacity(e.target.value);
  });
  document.getElementById('opacityRainViewer')?.addEventListener('input', (e) => {
    setRainOpacity(e.target.value);
  });

  // Cek otomatis tiap 3 menit HANYA saat tab aktif, layer menyala, & animasi tidak diputar
  radarState.autoRefreshTimer = setInterval(() => {
    if (!document.hidden && !radarState.rainTimer && isRadarOverlayActive()) {
      refreshPapuaRadar(false);
    }
  }, RADAR_CHECK_INTERVAL_MS);

  // Mode Hemat Tab-Return: otomatis cek citra terbaru saat kembali dari tab lain (min. jeda 2 menit)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (!isRadarOverlayActive() || radarState.rainTimer) return;

    const elapsed = Date.now() - radarState.lastCheckedAt;
    if (elapsed >= RADAR_TAB_RETURN_COOLDOWN_MS) {
      refreshPapuaRadar(false);
    }
  });

  syncRadarUI();
}
