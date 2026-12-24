// =========================================================================
// PapuaGeoWeather — Modul Data Master, State Aplikasi & Helper (WIT / UTC+9)
// Wilayah: Provinsi Papua (Induk — 9 Kabupaten/Kota)
// =========================================================================

// Koordinat pusat & zoom awal peta Provinsi Papua
const PAPUA_CENTER = [-2.05, 138.25];
const PAPUA_ZOOM = 7;

// Batas ketat pemantauan kebencanaan:
// Daratan Provinsi Papua + Teluk Cenderawasih & Samudra Pasifik (±100 km)
const PAPUA_STRICT_BOUNDS = {
  minLat: -4.50,
  maxLat: 0.30,
  minLng: 134.40,
  maxLng: 141.80
};

// Batas usia peringatan gempa/bencana AKTIF: maksimal 24 jam terakhir
// (Kejadian >24 jam tidak memicu Early Warning, KPI, badge, maupun notifikasi)
const ACTIVE_SEISMIC_MAX_AGE_MS = 24 * 3600 * 1000;

// Batas maksimal penarikan riwayat gempa (7 hari) untuk filter 3 Hari / 7 Hari
const MAX_HISTORY_SEISMIC_MS = 7 * 24 * 3600 * 1000;

// Endpoint dasar API Wilayah Indonesia v2 (untuk drill-down Distrik on-demand)
const WILAYAH_API_BASE = 'https://www.emsifa.com/api-wilayah-indonesia/v2';

// =========================================================================
// 1. DATA MASTER RESMI 9 KABUPATEN & KOTA PROVINSI PAPUA (INDUK)
//    (1 Kota + 8 Kabupaten • Kode Kemendagri 91 + altCode 94 fallback)
// =========================================================================
const PAPUA_CITIES = [
  {
    id: 'kota-jayapura',
    code: '91.71',
    altCode: '94.71',
    name: 'Kota Jayapura',
    type: 'kota',
    region: 'Mamta / Tabi',
    lat: -2.5337,
    lng: 140.7181
  },
  {
    id: 'kab-jayapura',
    code: '91.03',
    altCode: '94.03',
    name: 'Kab. Jayapura',
    type: 'kab',
    region: 'Mamta / Tabi',
    lat: -2.5736,
    lng: 140.5170
  },
  {
    id: 'kab-keerom',
    code: '91.11',
    altCode: '94.20',
    name: 'Kab. Keerom',
    type: 'kab',
    region: 'Mamta / Tabi',
    lat: -2.9347,
    lng: 140.7836
  },
  {
    id: 'kab-sarmi',
    code: '91.10',
    altCode: '94.19',
    name: 'Kab. Sarmi',
    type: 'kab',
    region: 'Mamta / Tabi',
    lat: -1.8685,
    lng: 138.7503
  },
  {
    id: 'kab-mamberamo-raya',
    code: '91.20',
    altCode: '94.28',
    name: 'Kab. Mamberamo Raya',
    type: 'kab',
    region: 'Mamta / Tabi',
    lat: -2.3150,
    lng: 138.0460
  },
  {
    id: 'kab-biak-numfor',
    code: '91.06',
    altCode: '94.09',
    name: 'Kab. Biak Numfor',
    type: 'kab',
    region: 'Saireri',
    lat: -1.1767,
    lng: 136.0820
  },
  {
    id: 'kab-supiori',
    code: '91.19',
    altCode: '94.27',
    name: 'Kab. Supiori',
    type: 'kab',
    region: 'Saireri',
    lat: -0.7420,
    lng: 135.6110
  },
  {
    id: 'kab-kepulauan-yapen',
    code: '91.05',
    altCode: '94.08',
    name: 'Kab. Kepulauan Yapen',
    type: 'kab',
    region: 'Saireri',
    lat: -1.8833,
    lng: 136.2389
  },
  {
    id: 'kab-waropen',
    code: '91.15',
    altCode: '94.26',
    name: 'Kab. Waropen',
    type: 'kab',
    region: 'Saireri',
    lat: -2.2667,
    lng: 136.3667
  }
];

// =========================================================================
// 2. PENYIMPANAN DATA RUNTIME & STATE GLOBAL APLIKASI
// =========================================================================
const liveWeatherByCity = new Map();
const districtCacheByCity = new Map();
let papuaBoundaryGeoJson = null;

let liveSeismicDisasters = [];
let liveBmkgWeatherAlerts = [];
let liveExtremeWeatherAlerts = [];
const seenAlertIds = new Set();

const state = {
  theme: 'light',
  basemap: 'topo',
  activeTab: 'wilayah',
  horizon: 0,
  regionFilter: 'all',
  weatherFilter: 'all',
  disasterFilter: 'all',
  disasterSourceFilter: 'all',
  disasterWindowHours: 24, // Default: hanya 24 jam terakhir (aktif)
  weatherStatus: 'loading',
  weatherUpdatedAt: null,
  disasterSyncStatus: { bmkg: 'loading', usgs: 'loading', gdacs: 'loading', meteo: 'loading' },
  searchQuery: '',
  leftPanelOpen: true,
  inspectorOpen: false,
  dashboardOpen: false,
  earlyWarningMinimized: false,
  layers: {
    boundaries: true,
    districts: true,
    cities: true,
    disasters: true,
    papuaBox: false
  },
  selectedCityId: null,
  selectedDistrictId: null,
  districtSearchQuery: '',
  districtLoadingCityId: null,
  districtPolygonProgress: { loaded: 0, total: 0 },
  autoSync: {
    enabled: true,
    ecoMode: true,
    disasterIntervalMin: 2,
    weatherIntervalMin: 15,
    lastDisasterSyncMs: 0,
    lastWeatherSyncMs: 0,
    nextDisasterSyncMs: 0,
    nextWeatherSyncMs: 0,
    pausedByHidden: false,
    desktopNotifEnabled: false,
    soundEnabled: false,
    initialSeismicLoaded: false,
    initialWeatherLoaded: false,
    isSyncingDisaster: false,
    isSyncingWeather: false
  },
  charts: {
    tempRain: null,
    weatherDist: null,
    disasterBar: null,
    inspectorHourly: null
  }
};

// =========================================================================
// 3. AKSELERATOR PERINGATAN AKTIF (<= 24 JAM) VS RIWAYAT (3 / 7 HARI)
// =========================================================================
const SEVERITY_RANK = { Awas: 0, Siaga: 1, Waspada: 2 };

/**
 * Mengembalikan HANYA peringatan aktif (gempa/bencana alam <= 24 jam terakhir,
 * BMKG Nowcast aktif, dan cuaca ekstrem Open-Meteo real-time).
 * Dipakai untuk Banner Early Warning, badge tab, KPI, grafik, dan notifikasi.
 */
function getActiveAlerts() {
  const now = Date.now();
  const freshSeismic = liveSeismicDisasters
    .filter((a) => !a.timestampMs || (now - a.timestampMs) <= ACTIVE_SEISMIC_MAX_AGE_MS)
    .map((a) => ({ ...a, isHistory: false }));

  return [...freshSeismic, ...liveBmkgWeatherAlerts, ...liveExtremeWeatherAlerts].sort((a, b) => {
    const diff = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
    if (diff !== 0) return diff;
    return (b.timestampMs || 0) - (a.timestampMs || 0);
  });
}

/**
 * Mengembalikan peringatan sesuai rentang waktu yang dipilih user (24j / 72j / 168j).
 * Kejadian gempa/bencana alam berusia >24 jam ditandai `isHistory: true`
 * sehingga tampil sebagai arsip riwayat abu-abu di bawah peringatan aktif.
 */
function getWindowedAlerts() {
  const now = Date.now();
  const windowMs = (state.disasterWindowHours || 24) * 3600 * 1000;

  const seismicInWindow = liveSeismicDisasters
    .filter((a) => !a.timestampMs || (now - a.timestampMs) <= windowMs)
    .map((a) => {
      const ageMs = a.timestampMs ? (now - a.timestampMs) : 0;
      return { ...a, isHistory: ageMs > ACTIVE_SEISMIC_MAX_AGE_MS };
    });

  const weatherAlerts = [...liveBmkgWeatherAlerts, ...liveExtremeWeatherAlerts].map((a) => ({
    ...a,
    isHistory: false
  }));

  return [...seismicInWindow, ...weatherAlerts].sort((a, b) => {
    // Peringatan aktif selalu tampil di atas riwayat
    if (Boolean(a.isHistory) !== Boolean(b.isHistory)) {
      return a.isHistory ? 1 : -1;
    }
    if (!a.isHistory) {
      const diff = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
      if (diff !== 0) return diff;
    }
    return (b.timestampMs || 0) - (a.timestampMs || 0);
  });
}

// =========================================================================
// 4. HELPER GEOGRAFI & PENCOCOKAN KETAT 9 KAB/KOTA PROVINSI PAPUA
// =========================================================================
function isStrictlyInPapuaRadius(lat, lng) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    !isNaN(lat) &&
    !isNaN(lng) &&
    lat >= PAPUA_STRICT_BOUNDS.minLat &&
    lat <= PAPUA_STRICT_BOUNDS.maxLat &&
    lng >= PAPUA_STRICT_BOUNDS.minLng &&
    lng <= PAPUA_STRICT_BOUNDS.maxLng
  );
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findNearestPapuaCity(lat, lng) {
  let nearest = PAPUA_CITIES[0];
  let minDist = Infinity;
  PAPUA_CITIES.forEach((c) => {
    const d = haversineKm(lat, lng, c.lat, c.lng);
    if (d < minDist) {
      minDist = d;
      nearest = c;
    }
  });
  return { city: nearest, distanceKm: minDist };
}

function extractBoundaryName(props) {
  if (!props) return '';
  return String(
    props.kabkot ||
    props.KABKOT ||
    props.NAME_2 ||
    props.WADMKK ||
    props.kemendagri_nama ||
    props.bps_nama ||
    props.nama ||
    props.name ||
    ''
  ).trim();
}

/**
 * Menghitung batas koordinat (bounding box) dari geometri GeoJSON [lng, lat].
 * Mendukung Polygon, MultiPolygon, dan GeometryCollection untuk membedakan
 * Kota Jayapura vs Kab. Jayapura secara akurat.
 */
function getFeatureGeoBounds(geometry) {
  if (!geometry) return null;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const walkCoords = (coords) => {
    if (!Array.isArray(coords) || coords.length === 0) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const lng = coords[0];
      const lat = coords[1];
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      return;
    }
    for (let i = 0; i < coords.length; i++) {
      walkCoords(coords[i]);
    }
  };

  const walkGeometry = (geom) => {
    if (!geom) return;
    if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      geom.geometries.forEach(walkGeometry);
    } else if (geom.coordinates) {
      walkCoords(geom.coordinates);
    }
  };

  walkGeometry(geometry);
  if (!isFinite(minLng) || !isFinite(maxLng)) return null;
  return {
    minLng,
    maxLng,
    minLat,
    maxLat,
    centerLng: (minLng + maxLng) / 2,
    centerLat: (minLat + maxLat) / 2
  };
}

/**
 * Mencocokkan fitur poligon TopoJSON/GeoJSON HANYA ke salah satu dari 9 Kab/Kota
 * Provinsi Papua (Induk). Mengembalikan `null` untuk 20 kab/kota provinsi pemekaran
 * (Papua Tengah, Papua Pegunungan, Papua Selatan) agar tidak ikut tergambar.
 */
function matchPapuaCityFromProps(props, feature = null) {
  if (!props) return null;

  // 1. Jika sudah ditandai saat pemuatan awal GeoJSON di api.js, langsung kembalikan
  if (props.__papuaCityId) {
    return PAPUA_CITIES.find((c) => c.id === props.__papuaCityId) || null;
  }

  const rawName = extractBoundaryName(props).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!rawName) return null;

  // Kumpulkan seluruh nilai properti & feature.id untuk deteksi kode/tipe Kota vs Kabupaten
  const allValuesText = [
    feature?.id != null ? String(feature.id) : '',
    ...Object.values(props).map((v) => (v == null ? '' : String(v)))
  ]
    .join(' | ')
    .toLowerCase();

  const cleaned = rawName
    .replace(/^kabupaten\s+/i, '')
    .replace(/^kab\.?\s+/i, '')
    .replace(/^kota\s+/i, '')
    .replace(/\s+kota$/i, '')
    .replace(/^kep\.?\s+/i, 'kepulauan ')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Pemetaan khusus Jayapura (Kota Jayapura vs Kab. Jayapura)
  if (cleaned === 'jayapura') {
    // Lapis A: Geometri fisik (Kota Jayapura seluruhnya di timur > 140.30°E)
    const bounds = getFeatureGeoBounds(feature?.geometry);
    if (bounds) {
      const isKotaByGeo = bounds.minLng > 140.30;
      return PAPUA_CITIES.find((c) => c.id === (isKotaByGeo ? 'kota-jayapura' : 'kab-jayapura')) || null;
    }

    // Lapis B: Kode resmi Kemendagri/BPS (91.71 / 94.71 = Kota, 91.03 / 94.03 = Kab)
    if (/(?:^|[^\d])(?:91|94)\.?71(?:[^\d]|$)/.test(allValuesText)) {
      return PAPUA_CITIES.find((c) => c.id === 'kota-jayapura') || null;
    }
    if (/(?:^|[^\d])(?:91|94)\.?03(?:[^\d]|$)/.test(allValuesText)) {
      return PAPUA_CITIES.find((c) => c.id === 'kab-jayapura') || null;
    }

    // Lapis C: Deteksi teks seluruh properti (Kota / Kotamadya / City / Municipality)
    const sanitizedText = allValuesText.replace(/kab(?:upaten)?\s*\/\s*kota/g, '');
    const isKotaByText = /\b(?:kota|kotamadya|kodya|city|municipality)\b/i.test(sanitizedText);
    return PAPUA_CITIES.find((c) => c.id === (isKotaByText ? 'kota-jayapura' : 'kab-jayapura')) || null;
  }

  // Pemetaan eksak 7 kabupaten lainnya agar tidak salah cocok (mis. Mamberamo Raya vs Tengah)
  if (cleaned === 'keerom') return PAPUA_CITIES.find((c) => c.id === 'kab-keerom') || null;
  if (cleaned === 'sarmi') return PAPUA_CITIES.find((c) => c.id === 'kab-sarmi') || null;
  if (cleaned === 'mamberamo raya') return PAPUA_CITIES.find((c) => c.id === 'kab-mamberamo-raya') || null;
  if (cleaned === 'biak numfor') return PAPUA_CITIES.find((c) => c.id === 'kab-biak-numfor') || null;
  if (cleaned === 'supiori') return PAPUA_CITIES.find((c) => c.id === 'kab-supiori') || null;
  if (cleaned === 'kepulauan yapen' || cleaned === 'yapen' || cleaned === 'yapen waropen') {
    return PAPUA_CITIES.find((c) => c.id === 'kab-kepulauan-yapen') || null;
  }
  if (cleaned === 'waropen') return PAPUA_CITIES.find((c) => c.id === 'kab-waropen') || null;

  return null;
}

// =========================================================================
// 5. HELPER CUACA WMO, EKSTRAKSI PRAKIRAAN WIT & IKON SVG (NOL EMOJI)
// =========================================================================
function classifyWmoCode(code, rainMm = 0) {
  if ([95, 96, 99].includes(code) || rainMm >= 10) return 'storm';
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code) || rainMm >= 0.4) return 'rain';
  if ([2, 3, 45, 48].includes(code)) return 'cloudy';
  return 'clear';
}

function wmoDescriptionId(code) {
  const mapDesc = {
    0: 'Cerah',
    1: 'Cerah Berawan',
    2: 'Berawan Sebagian',
    3: 'Berawan Tebal',
    45: 'Berkabut',
    48: 'Kabut Tebal',
    51: 'Gerimis Ringan',
    53: 'Gerimis Sedang',
    55: 'Gerimis Lebat',
    61: 'Hujan Ringan',
    63: 'Hujan Sedang',
    65: 'Hujan Lebat',
    80: 'Hujan Lokal Ringan',
    81: 'Hujan Lokal Sedang',
    82: 'Hujan Lokal Lebat',
    95: 'Badai Petir',
    96: 'Badai Petir & Hujan Es',
    99: 'Badai Petir Ekstrem'
  };
  return mapDesc[code] || 'Berawan';
}

function getWeatherMeta(category) {
  const mapMeta = {
    clear:  { label: 'Cerah',       shortLabel: 'Cerah',   hex: '#f59e0b', badgeBg: 'bg-amber-100 dark:bg-amber-500/20',   badgeText: 'text-amber-800 dark:text-amber-300' },
    cloudy: { label: 'Berawan',     shortLabel: 'Berawan', hex: '#64748b', badgeBg: 'bg-slate-200 dark:bg-slate-700',      badgeText: 'text-slate-800 dark:text-slate-200' },
    rain:   { label: 'Hujan',       shortLabel: 'Hujan',   hex: '#0ea5e9', badgeBg: 'bg-sky-100 dark:bg-sky-500/20',       badgeText: 'text-sky-800 dark:text-sky-300' },
    storm:  { label: 'Lebat/Petir', shortLabel: 'Petir',   hex: '#4f46e5', badgeBg: 'bg-indigo-100 dark:bg-indigo-500/20', badgeText: 'text-indigo-800 dark:text-indigo-300' }
  };
  return mapMeta[category] || mapMeta.cloudy;
}

function getWeatherSvg(category, size = 16) {
  if (category === 'clear') {
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`;
  }
  if (category === 'cloudy') {
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>`;
  }
  if (category === 'rain') {
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#0284c7" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M16 14v6"/><path d="M8 14v6"/><path d="M12 16v6"/></svg>`;
  }
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#4f46e5" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16.326A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 .5 8.973"/><path d="m13 12-3 5h4l-3 5"/></svg>`;
}

function getWindDirectionLabel(deg) {
  if (deg == null || isNaN(deg)) return '—';
  const dirs = ['Utara', 'Timur Laut', 'Timur', 'Tenggara', 'Selatan', 'Barat Daya', 'Barat', 'Barat Laut'];
  return dirs[Math.round(deg / 45) % 8];
}

function extractWeatherReading(live, horizon = state.horizon) {
  if (!live || !live.current) {
    return {
      loaded: false,
      temp: null,
      humidity: null,
      rain: 0,
      wind: null,
      windDir: '—',
      wmoCode: 2,
      desc: 'Memuat data...',
      category: 'cloudy',
      timeIso: null
    };
  }

  if (horizon === 0 || !live.hourly || !live.hourly.time || live.hourly.time.length === 0) {
    const c = live.current;
    const cat = classifyWmoCode(c.weather_code, c.precipitation);
    return {
      loaded: true,
      temp: Math.round(c.temperature_2m),
      humidity: Math.round(c.relative_humidity_2m),
      rain: Number((c.precipitation || 0).toFixed(1)),
      wind: Math.round(c.wind_speed_10m),
      windDir: getWindDirectionLabel(c.wind_direction_10m),
      wmoCode: c.weather_code,
      desc: wmoDescriptionId(c.weather_code),
      category: cat,
      timeIso: c.time
    };
  }

  // Cocokkan jam prakiraan terdekat menggunakan offset zona waktu WIT (+09:00)
  const targetMs = Date.now() + horizon * 3600 * 1000;
  let bestIdx = 0;
  let minDiff = Infinity;
  live.hourly.time.forEach((tStr, idx) => {
    const ms = new Date(tStr + '+09:00').getTime();
    const diff = Math.abs(ms - targetMs);
    if (diff < minDiff) {
      minDiff = diff;
      bestIdx = idx;
    }
  });

  const h = live.hourly;
  const wCode = h.weather_code[bestIdx];
  const rainVal = Number((h.precipitation[bestIdx] || 0).toFixed(1));
  const cat = classifyWmoCode(wCode, rainVal);

  return {
    loaded: true,
    temp: Math.round(h.temperature_2m[bestIdx]),
    humidity: Math.round(h.relative_humidity_2m[bestIdx]),
    rain: rainVal,
    wind: Math.round(h.wind_speed_10m[bestIdx]),
    windDir: getWindDirectionLabel(h.wind_direction_10m[bestIdx]),
    wmoCode: wCode,
    desc: wmoDescriptionId(wCode),
    category: cat,
    timeIso: h.time[bestIdx]
  };
}

function getCityReading(city, horizon = state.horizon) {
  return extractWeatherReading(liveWeatherByCity.get(city.id), horizon);
}

function getDistrictReading(district, horizon = state.horizon) {
  return extractWeatherReading(district?.weather, horizon);
}

// =========================================================================
// 6. HELPER FORMAT WAKTU WIT (ASIA/JAYAPURA), KEAMANAN HTML & UTILITAS UI
// =========================================================================
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatWitTimeHHMM(dateObj) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jayapura',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(dateObj);
  const hh = parts.find((p) => p.type === 'hour')?.value || '00';
  const mm = parts.find((p) => p.type === 'minute')?.value || '00';
  return `${hh === '24' ? '00' : hh}:${mm}`;
}

function formatWitClock(dateObj) {
  return `${formatWitTimeHHMM(dateObj)} WIT`;
}

function formatWitDateTime(dateObj) {
  const dPart = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jayapura',
    day: '2-digit',
    month: 'short'
  }).format(dateObj);
  return `${dPart} ${formatWitTimeHHMM(dateObj)} WIT`;
}

function formatMmSs(msRemaining) {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function formatRelativeAgo(ms) {
  if (!ms) return 'Baru saja';
  const diffMin = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (diffMin < 1) return 'Baru saja';
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} jam lalu`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} hari lalu`;
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const styles = {
    info: 'bg-slate-900/95 text-white border-slate-700',
    success: 'bg-emerald-700/95 text-white border-emerald-500',
    warning: 'bg-amber-600/95 text-white border-amber-400',
    danger: 'bg-rose-700/95 text-white border-rose-500'
  };

  const el = document.createElement('div');
  el.className = `pointer-events-auto px-3.5 py-2.5 rounded-xl border text-xs font-semibold shadow-lg backdrop-blur-md transition-all duration-300 ${styles[type] || styles.info}`;
  el.textContent = message;
  container.appendChild(el);

  setTimeout(() => {
    el.classList.add('opacity-0', '-translate-y-2');
    setTimeout(() => el.remove(), 300);
  }, 3800);
}

function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text)
      .then(() => showToast('Teks rilis BMKG Papua berhasil disalin.', 'success'))
      .catch(() => fallbackCopyText(text));
    return;
  }
  fallbackCopyText(text);
}

function fallbackCopyText(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(ok ? 'Teks rilis BMKG Papua berhasil disalin.' : 'Gagal menyalin teks.', ok ? 'success' : 'warning');
  } catch (err) {
    showToast('Tidak dapat menyalin teks di browser ini.', 'warning');
  }
}

function refreshIcons() {
  if (typeof lucide !== 'undefined' && typeof lucide.createIcons === 'function') {
    lucide.createIcons();
  }
}
