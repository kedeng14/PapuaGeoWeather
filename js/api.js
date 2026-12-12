// =========================================================================
// PapuaGeoWeather — Modul API Real-Time, Notifikasi & Auto-Sync (Mode Hemat)
// Sumber Data: Open-Meteo (WIT), BMKG TEWS & Nowcast Papua (/91), USGS,
//              GDACS, TopoJSON Atlas Indonesia, dan API Wilayah v2 (Distrik)
// =========================================================================

// =========================================================================
// 1. UTILITAS FETCH DENGAN FALLBACK CORS PARALEL & ARCGIS JSONP
// =========================================================================
function isValidXmlPayload(txt) {
  const cleaned = String(txt || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned.startsWith('<')) return false;
  if (/^<!doctype\s+html|^<html\b/i.test(cleaned)) return false;
  return /<(rss|feed|alert|cap:alert|\?xml)\b/i.test(cleaned);
}

function appendCacheBuster(url) {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_cb=${Math.floor(Date.now() / 60000)}`;
}

async function fetchSingleAttempt(url, asText, expectXml, timeoutMs, unwrapAllOriginsJson = false, validator = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    let result;
    if (unwrapAllOriginsJson) {
      const wrapper = await res.json();
      const contents = wrapper && typeof wrapper.contents === 'string' ? wrapper.contents : '';
      if (!contents) throw new Error('Konten proxy kosong');
      if (asText) {
        if (expectXml && !isValidXmlPayload(contents)) throw new Error('XML tidak valid');
        result = contents;
      } else {
        result = JSON.parse(contents);
      }
    } else if (asText) {
      const txt = await res.text();
      if (expectXml && !isValidXmlPayload(txt)) throw new Error('XML tidak valid');
      result = txt;
    } else {
      result = await res.json();
    }

    if (typeof validator === 'function' && !validator(result)) {
      throw new Error('Payload tidak lolos validasi');
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithCorsFallback(url, asText = false, expectXml = false, options = {}) {
  const {
    directTimeoutMs = 4500,
    proxyTimeoutMs = 11000,
    cacheBust = false,
    validator = null
  } = options || {};

  const targetUrl = cacheBust ? appendCacheBuster(url) : url;

  // 1. Coba akses langsung terlebih dahulu
  try {
    return await fetchSingleAttempt(targetUrl, asText, expectXml, directTimeoutMs, false, validator);
  } catch (directErr) {
    // Lanjut ke jalur proxy CORS paralel
  }

  // 2. Jalankan beberapa proxy CORS secara paralel, ambil respons valid tercepat
  const proxyJobs = [
    fetchSingleAttempt(`https://corsproxy.io/?url=${encodeURIComponent(targetUrl)}`, asText, expectXml, proxyTimeoutMs, false, validator),
    fetchSingleAttempt(`https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`, asText, expectXml, proxyTimeoutMs, false, validator),
    fetchSingleAttempt(`https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`, asText, expectXml, proxyTimeoutMs, true, validator),
    fetchSingleAttempt(`https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`, asText, expectXml, proxyTimeoutMs, false, validator)
  ];

  try {
    return await Promise.any(proxyJobs);
  } catch (aggErr) {
    throw new Error(`Semua jalur CORS gagal untuk ${url}`);
  }
}

/**
 * Akses JSONP langsung ke ArcGIS REST BMKG (bebas CORS & tanpa proxy pihak ketiga).
 */
function fetchArcGisJsonp(url, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const cbName = `__bmkgPapuaArcGisCb_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const script = document.createElement('script');
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
      if (script.parentNode) script.parentNode.removeChild(script);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('ArcGIS JSONP timeout'));
    }, timeoutMs);

    window[cbName] = (data) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (data && Array.isArray(data.features) && data.features.length > 0) {
        resolve(data);
      } else {
        reject(new Error('ArcGIS JSONP kosong'));
      }
    };

    script.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('ArcGIS JSONP gagal dimuat'));
    };

    const sep = url.includes('?') ? '&' : '?';
    script.src = `${url}${sep}callback=${cbName}&_cb=${Date.now()}`;
    document.head.appendChild(script);
  });
}

// Helper pembacaan XML yang aman terhadap default namespace (CAP 1.2)
function xmlElements(parent, localName) {
  if (!parent) return [];
  try {
    if (typeof parent.getElementsByTagNameNS === 'function') {
      const byNs = Array.from(parent.getElementsByTagNameNS('*', localName));
      if (byNs.length > 0) return byNs;
    }
  } catch (e) {
    // Fallback ke getElementsByTagName
  }
  return typeof parent.getElementsByTagName === 'function'
    ? Array.from(parent.getElementsByTagName(localName))
    : [];
}

function xmlText(parent, localName) {
  const el = xmlElements(parent, localName)[0];
  return el ? (el.textContent || '').trim() : '';
}

// =========================================================================
// 2. MUAT BATAS ADMINISTRASI 9 KAB/KOTA PROVINSI PAPUA (TOPOJSON TERFILTER)
// =========================================================================
async function loadPapuaBoundaries() {
  const urls = [
    'https://cdn.jsdelivr.net/gh/ghapsara/indonesia-atlas@master/kabupaten-kota/Papua/papua-simplified-topo.json',
    'https://raw.githubusercontent.com/ghapsara/indonesia-atlas/master/kabupaten-kota/Papua/papua-simplified-topo.json'
  ];

  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const payload = await res.json();

      let rawGeo = null;
      if (payload && payload.type === 'Topology' && typeof topojson !== 'undefined') {
        const objKey = Object.keys(payload.objects || {})[0];
        if (!objKey) continue;
        rawGeo = topojson.feature(payload, payload.objects[objKey]);
      } else if (payload && payload.type === 'FeatureCollection') {
        rawGeo = payload;
      }

      if (rawGeo && Array.isArray(rawGeo.features)) {
        // Filter ketat: HANYA render 9 Kab/Kota Provinsi Papua (Induk)
        const filteredFeatures = rawGeo.features.filter(
          (feat) => matchPapuaCityFromProps(feat.properties) !== null
        );
        papuaBoundaryGeoJson = {
          type: 'FeatureCollection',
          features: filteredFeatures
        };

        if (typeof renderBoundariesLayer === 'function') renderBoundariesLayer();
        if (typeof renderDisasterMapLayer === 'function') renderDisasterMapLayer();
        return;
      }
    } catch (err) {
      console.warn('Gagal memuat batas administrasi Papua dari:', url, err);
    }
  }

  showToast('Lapisan batas administrasi 9 Kab/Kota Papua sedang tidak dapat dijangkau.', 'warning');
}

// =========================================================================
// 3. API WILAYAH INDONESIA V2 — DRILL-DOWN LEVEL DISTRIK (KODE 91 + FALLBACK 94)
// =========================================================================
async function fetchWilayahJson(path) {
  const url = `${WILAYAH_API_BASE}${path}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) return await res.json();
  } catch (err) {
    // Fallback via proxy CORS bila diperlukan
  }
  return await fetchWithCorsFallback(url, false, false);
}

/**
 * Mengambil daftar Distrik resmi untuk 1 Kab/Kota di Provinsi Papua.
 * Mencoba kode Kemendagri baru (`91.xx`) terlebih dahulu, lalu otomatis fallback ke `94.xx`.
 */
async function fetchDistrictListForPapuaCity(city) {
  const candidateCodes = [city.code, city.altCode].filter(Boolean);

  for (const code of candidateCodes) {
    try {
      const distJson = await fetchWilayahJson(`/districts/${code}.json`);
      const rawList = Array.isArray(distJson?.data)
        ? distJson.data
        : Array.isArray(distJson)
          ? distJson
          : [];

      const mapped = rawList
        .filter((d) => d && d.name && typeof d.lat === 'number' && typeof d.lng === 'number')
        .map((d) => ({
          id: String(d.id),
          name: String(d.name).trim(),
          lat: Number(d.lat),
          lng: Number(d.lng),
          has_path: d.has_path !== false,
          polygons: null,
          weather: null
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'id'));

      if (mapped.length > 0) return mapped;
    } catch (err) {
      // Coba kode cadangan berikutnya
    }
  }

  return [];
}

/**
 * Deteksi otomatis urutan pasangan koordinat [lat, lng] vs [lng, lat] wilayah Indonesia.
 */
function normalizeCoordPairForIndonesia(pair) {
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const a = Number(pair[0]);
  const b = Number(pair[1]);
  if (isNaN(a) || isNaN(b)) return null;
  if (a >= 90 && a <= 145 && b >= -15 && b <= 10) return [b, a]; // GeoJSON [lng, lat] -> Leaflet [lat, lng]
  if (b >= 90 && b <= 145 && a >= -15 && a <= 10) return [a, b]; // Sudah [lat, lng]
  if (Math.abs(a) <= 90 && Math.abs(b) <= 180) return [a, b];
  return null;
}

/**
 * Normalisasi payload poligon batas Distrik (GeoJSON maupun array path) ke ring Leaflet.
 */
function extractLeafletPolygonsFromPayload(payload) {
  const root = payload?.data !== undefined ? payload.data : payload;
  if (!root) return [];

  const ringsList = [];

  const pushPolygonRings = (rings) => {
    if (!Array.isArray(rings) || rings.length === 0) return;
    const normalizedRings = rings
      .map((ring) => (Array.isArray(ring) ? ring.map(normalizeCoordPairForIndonesia).filter(Boolean) : []))
      .filter((ring) => ring.length >= 3);
    if (normalizedRings.length > 0) ringsList.push(normalizedRings);
  };

  const walkGeometry = (geom) => {
    if (!geom) return;
    if (geom.type === 'FeatureCollection' && Array.isArray(geom.features)) {
      geom.features.forEach((f) => walkGeometry(f.geometry || f));
      return;
    }
    if (geom.type === 'Feature' && geom.geometry) {
      walkGeometry(geom.geometry);
      return;
    }
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      pushPolygonRings(geom.coordinates);
      return;
    }
    if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      geom.coordinates.forEach((poly) => pushPolygonRings(poly));
      return;
    }
    if (geom.geometry) {
      walkGeometry(geom.geometry);
      return;
    }

    const rawArr = Array.isArray(geom.path)
      ? geom.path
      : Array.isArray(geom.paths)
        ? geom.paths
        : Array.isArray(geom.coordinates)
          ? geom.coordinates
          : Array.isArray(geom)
            ? geom
            : null;

    if (!rawArr || rawArr.length === 0) return;

    const first = rawArr[0];
    if (Array.isArray(first) && typeof first[0] === 'number') {
      pushPolygonRings([rawArr]);
    } else if (Array.isArray(first) && Array.isArray(first[0]) && typeof first[0][0] === 'number') {
      pushPolygonRings(rawArr);
    } else if (Array.isArray(first) && Array.isArray(first[0]) && Array.isArray(first[0][0])) {
      rawArr.forEach((poly) => pushPolygonRings(poly));
    }
  };

  walkGeometry(root);
  return ringsList;
}

// =========================================================================
// 4. FETCH CUACA LIVE OPEN-METEO (BATCH 9 KAB/KOTA • ZONA WAKTU WIT)
// =========================================================================
async function fetchLiveWeatherAllCities(isBackground = false) {
  if (state.autoSync.isSyncingWeather) return;
  state.autoSync.isSyncingWeather = true;
  state.weatherStatus = 'loading';
  if (typeof updateWeatherStatusUI === 'function') updateWeatherStatusUI();

  try {
    const lats = PAPUA_CITIES.map((c) => c.lat.toFixed(4)).join(',');
    const lngs = PAPUA_CITIES.map((c) => c.lng.toFixed(4)).join(',');
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m&hourly=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m&forecast_days=4&timezone=Asia%2FJayapura`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const items = Array.isArray(data) ? data : [data];

    items.forEach((entry, idx) => {
      const city = PAPUA_CITIES[idx];
      if (city && entry && entry.current) {
        liveWeatherByCity.set(city.id, {
          current: entry.current,
          hourly: entry.hourly || null
        });
      }
    });

    state.weatherStatus = 'ok';
    state.weatherUpdatedAt = new Date();
    state.disasterSyncStatus.meteo = 'ok';
    state.autoSync.lastWeatherSyncMs = Date.now();
    state.autoSync.nextWeatherSyncMs = Date.now() + state.autoSync.weatherIntervalMin * 60000;

    const newlyFoundWeatherAlerts = detectExtremeWeatherFromLive();
    if (state.autoSync.initialWeatherLoaded && newlyFoundWeatherAlerts.length > 0) {
      handleNewAlertsDetected(newlyFoundWeatherAlerts);
    } else {
      liveExtremeWeatherAlerts.forEach((a) => seenAlertIds.add(a.id));
    }
    state.autoSync.initialWeatherLoaded = true;

    if (typeof updateWeatherStatusUI === 'function') updateWeatherStatusUI();
    if (typeof updateDisasterStatusDots === 'function') updateDisasterStatusDots();
    if (typeof renderAllWeatherViews === 'function') renderAllWeatherViews();
    if (typeof renderDisasterViews === 'function') renderDisasterViews();
    updateAutoSyncUI();

    if (!isBackground) {
      showToast(`Cuaca live 9 Kab/Kota Provinsi Papua diperbarui (${formatWitClock(state.weatherUpdatedAt)})`, 'success');
    }
  } catch (err) {
    console.error('Open-Meteo Papua error:', err);
    state.weatherStatus = 'error';
    state.disasterSyncStatus.meteo = 'error';
    if (typeof updateWeatherStatusUI === 'function') updateWeatherStatusUI();
    if (typeof updateDisasterStatusDots === 'function') updateDisasterStatusDots();
    if (typeof renderCityList === 'function') renderCityList();
    if (!isBackground) {
      showToast('Gagal menarik data cuaca live dari Open-Meteo. Coba klik Segarkan.', 'danger');
    }
  } finally {
    state.autoSync.isSyncingWeather = false;
  }
}

/**
 * Deteksi otomatis cuaca ekstrem real-time dari data Open-Meteo di 9 Kab/Kota Papua.
 */
function detectExtremeWeatherFromLive() {
  const detected = [];
  const newlyFound = [];
  const nowMs = Date.now();

  PAPUA_CITIES.forEach((city) => {
    const r = getCityReading(city, 0);
    if (!r.loaded) return;

    const isThunder = [95, 96, 99].includes(r.wmoCode);
    const isHeavyRain = r.rain >= 10;
    const isStrongWind = r.wind >= 35;

    if (!isThunder && !isHeavyRain && !isStrongWind) return;

    let severity = 'Waspada';
    let title = `Cuaca Ekstrem di ${city.name}`;
    let advice = 'Pantau kondisi cuaca lokal dan hindari berteduh di bawah pohon besar atau area rawan longsor.';

    if ((isThunder && r.rain >= 8) || r.rain >= 20 || r.wind >= 50) {
      severity = 'Awas';
      title = isThunder ? `Badai Petir & Hujan Ekstrem — ${city.name}` : `Hujan Sangat Lebat / Angin Kencang — ${city.name}`;
      advice = 'Tunda aktivitas luar ruang & pelayaran rakyat yang tidak mendesak; waspadai banjir bandang, longsor, dan sambaran petir.';
    } else if (isThunder || isHeavyRain) {
      severity = 'Siaga';
      title = isThunder ? `Badai Petir Terdeteksi — ${city.name}` : `Hujan Lebat (${r.rain} mm/jam) — ${city.name}`;
      advice = 'Waspadai genangan cepat, luapan sungai, jalan licin, dan berkurangnya jarak pandang.';
    } else if (isStrongWind) {
      severity = 'Waspada';
      title = `Angin Kencang (${r.wind} km/jam) — ${city.name}`;
      advice = 'Waspadai gelombang tinggi di pesisir Teluk Cenderawasih/Pasifik serta dahan patah di daratan.';
    }

    const hourBucket = r.timeIso ? r.timeIso.slice(0, 13) : new Date().toISOString().slice(0, 13);
    const id = `meteo-papua-${city.id}-${severity}-${hourBucket}`;

    const alertObj = {
      id,
      source: 'Open-Meteo Live',
      category: 'weather',
      severity,
      title,
      location: `${city.name} (${city.region})`,
      lat: city.lat,
      lng: city.lng,
      radiusKm: severity === 'Awas' ? 22 : 15,
      timestampMs: nowMs,
      timeLabel: r.timeIso ? formatWitDateTime(new Date(r.timeIso + '+09:00')) : formatWitDateTime(new Date()),
      summary: `${r.desc} • Suhu ${r.temp}°C • Curah hujan ${r.rain} mm/jam • Angin ${r.wind} km/jam (${r.windDir}) • Kelembapan ${r.humidity}%.`,
      advice,
      cityId: city.id,
      metrics: { rain: r.rain, wind: r.wind, temp: r.temp, wmo: r.wmoCode }
    };

    detected.push(alertObj);
    if (!seenAlertIds.has(id)) {
      newlyFound.push(alertObj);
    }
  });

  liveExtremeWeatherAlerts = detected;
  return newlyFound;
}

// =========================================================================
// 5. FETCH DATA KEBENCANAAN KHUSUS PROVINSI PAPUA (BMKG, USGS, GDACS)
//    Batas tarik maksimal 7 hari (untuk filter 3/7 Hari); alert aktif <= 24 Jam
// =========================================================================
function parseBmkgCoordinates(coordStr, lintangStr, bujurStr) {
  if (coordStr && coordStr.includes(',')) {
    const [latS, lngS] = coordStr.split(',').map((s) => parseFloat(s.trim()));
    if (!isNaN(latS) && !isNaN(lngS)) return { lat: latS, lng: lngS };
  }
  let lat = parseFloat(String(lintangStr || '').replace(/[^\d.]/g, ''));
  let lng = parseFloat(String(bujurStr || '').replace(/[^\d.]/g, ''));
  if (String(lintangStr || '').toUpperCase().includes('LS')) lat = -Math.abs(lat);
  if (String(bujurStr || '').toUpperCase().includes('BB')) lng = -Math.abs(lng);
  return { lat, lng };
}

async function fetchBmkgPapua() {
  const endpoints = [
    'https://data.bmkg.go.id/DataMKG/TEWS/autogempa.json',
    'https://data.bmkg.go.id/DataMKG/TEWS/gempadirasakan.json',
    'https://data.bmkg.go.id/DataMKG/TEWS/gempaterkini.json'
  ];

  const collected = [];
  let anySuccess = false;

  await Promise.all(endpoints.map(async (ep) => {
    try {
      const data = await fetchWithCorsFallback(ep, false);
      anySuccess = true;
      const raw = data?.Infogempa?.gempa;
      if (!raw) return;
      const arr = Array.isArray(raw) ? raw : [raw];

      arr.forEach((g) => {
        const { lat, lng } = parseBmkgCoordinates(g.Coordinates, g.Lintang, g.Bujur);
        if (!isStrictlyInPapuaRadius(lat, lng)) return;

        const mag = parseFloat(g.Magnitude) || 0;
        const dtMs = g.DateTime ? new Date(g.DateTime).getTime() : Date.now();
        // Batas maksimal 7 hari (peringatan aktif <= 24 jam disaring oleh getActiveAlerts())
        if (isNaN(dtMs) || Date.now() - dtMs > MAX_HISTORY_SEISMIC_MS) return;

        const potensiLower = String(g.Potensi || '').toLowerCase();
        const tsunamiPot = potensiLower.includes('berpotensi tsunami') && !potensiLower.includes('tidak berpotensi tsunami');
        let severity = 'Waspada';
        if (tsunamiPot || mag >= 6.0) severity = 'Awas';
        else if (mag >= 4.8 || (g.Dirasakan && g.Dirasakan !== '-')) severity = 'Siaga';

        const shakemapUrl = g.Shakemap ? `https://data.bmkg.go.id/DataMKG/TEWS/${g.Shakemap}` : null;
        const dirasakanClean = g.Dirasakan && g.Dirasakan !== '-' ? String(g.Dirasakan).trim() : '';
        const id = `bmkg-papua-${dtMs}-${mag.toFixed(1)}-${lat.toFixed(2)}-${lng.toFixed(2)}`;

        collected.push({
          id,
          source: 'BMKG TEWS',
          category: 'seismic',
          severity,
          title: `Gempa M ${mag.toFixed(1)} — ${g.Wilayah || 'Wilayah Papua'}`,
          location: g.Wilayah || `${lat.toFixed(2)}, ${lng.toFixed(2)}`,
          lat,
          lng,
          radiusKm: Math.max(18, Math.round(mag * 9)),
          timestampMs: dtMs,
          timeLabel: formatWitDateTime(new Date(dtMs)),
          summary: `Kedalaman ${g.Kedalaman || '—'} • ${g.Potensi || 'Gempa tektonik di sekitar Provinsi Papua'}${dirasakanClean ? ` • Dirasakan: ${dirasakanClean}` : ''}.`,
          advice: tsunamiPot
            ? 'PERINGATAN TSUNAMI: Segera menjauh dari pesisir pantai dan menuju dataran tinggi mengikuti arahan BPBD setempat.'
            : 'Tetap tenang, periksa kondisi struktur bangunan sekitar, dan waspadai potensi gempa susulan.',
          shakemapUrl,
          externalUrl: 'https://warning.bmkg.go.id/',
          metrics: { mag, depth: g.Kedalaman || '—', potensi: g.Potensi || '', dirasakan: dirasakanClean }
        });
      });
    } catch (err) {
      // Endpoint individual gagal; lanjutkan endpoint lainnya
    }
  }));

  return { items: collected, ok: anySuccess };
}

function formatBmkgPapuaVerbatimText(rawText) {
  let cleaned = String(rawText || '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  cleaned = cleaned
    .replace(/\s+(Dan\s+dapat\s+meluas\s+ke\s+wilayah)/gi, '\n\n$1\n')
    .replace(/\s+(Kondisi\s+ini\s+diperkirakan)/gi, '\n\n$1')
    .replace(/\s+(Prakirawan\s+BMKG\s*[-–])/gi, '\n$1')
    .replace(/(?:,\s*|\s+)((?:Kabupaten|Kota)\s+[A-Z][A-Za-z\s]{1,25}:)/g, ',\n$1')
    .replace(/\bdi\s+((?:Kabupaten|Kota)\s+[A-Z][A-Za-z\s]{1,25}:)/g, 'di\n\n$1')
    .replace(/,\n\n/g, '\n\n')
    .replace(/\n,\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleaned;
}

/**
 * Memastikan teks/judul benar-benar merujuk ke Provinsi Papua (Induk),
 * bukan Papua Barat, Papua Tengah, Papua Pegunungan, Papua Selatan, atau Papua Barat Daya.
 */
function isStrictPapuaIndukText(text) {
  const lower = String(text || '').toLowerCase();
  if (!lower.includes('papua')) return false;
  if (/papua\s+(barat|tengah|pegunungan|selatan|barat\s+daya)/i.test(lower)) return false;
  return true;
}

/**
 * Sumber Resmi #1 Nowcasting BMKG: Halaman Nowcasting Provinsi Papua (/nowcasting/91).
 */
async function fetchBmkgNowcastPagePapua() {
  const pageUrl = 'https://www.bmkg.go.id/peringatan-dini/curah-hujan/nowcasting/91';
  try {
    const htmlText = await fetchWithCorsFallback(pageUrl, true, false, {
      directTimeoutMs: 5000,
      proxyTimeoutMs: 12000,
      cacheBust: true,
      validator: (txt) =>
        typeof txt === 'string' &&
        /Peringatan\s+Dini\s+Cuaca/i.test(txt) &&
        /(?:Kabupaten|Kota)\s+[A-Za-z]+\s*:/i.test(txt)
    });
    if (!htmlText) return null;

    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    doc.querySelectorAll('script, style, nav, header, footer').forEach((el) => el.remove());
    const bodyText = (doc.body?.innerText || doc.body?.textContent || '').replace(/\s+/g, ' ').trim();

    const fullMatch = bodyText.match(
      /((?:UPDATE\s+)?Peringatan\s+Dini\s+Cuaca\s+(?:Wilayah\s+)?Papua[\s\S]*?(?:Prakirawan\s+BMKG\s*[-–]\s*Papua|hingga\s+pkl\.?\s*\d{1,2}[:.]\d{2}\s*WIT))/i
    );
    if (!fullMatch || !fullMatch[1]) return null;
    if (!isStrictPapuaIndukText(fullMatch[1].slice(0, 120))) return null;

    const formattedText = formatBmkgPapuaVerbatimText(fullMatch[1]);
    const untilMatch = formattedText.match(/hingga\s+pkl\.?\s*(\d{1,2}[:.]\d{2}\s*WIT)/i);
    const issuedMatch = formattedText.match(/tgl\.?\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})\s*pkl\.?\s*(\d{1,2}[:.]\d{2}\s*WIT)/i);

    return {
      fullText: formattedText,
      validUntil: untilMatch ? `s/d pkl ${untilMatch[1].replace('.', ':')}` : null,
      issuedLabel: issuedMatch ? `${issuedMatch[1]}, ${issuedMatch[2].replace('.', ':')}` : null,
      url: pageUrl,
      origin: 'page'
    };
  } catch (err) {
    return null;
  }
}

/**
 * Sumber Resmi #2 Nowcasting BMKG: ArcGIS Feature Layer (JSONP Langsung + CORS Fallback)
 * Terfilter ketat khusus Provinsi Papua (kode 91 / namaprovinsi = PAPUA).
 */
async function fetchBmkgNowcastArcGisPapua() {
  const queryUrl =
    'https://nowcasting.bmkg.go.id/arcgis/rest/services/production/nowcasting_publik_phase2/MapServer/2/query' +
    '?where=' + encodeURIComponent("UPPER(namaprovinsi) = 'PAPUA' OR kodewilayah LIKE '91%'") +
    '&outFields=namakecamatan,namakotakab,namaprovinsi,tipearea,waktupembuatan,waktuberlaku,waktuberakhir,kategoridampak,idlaporan,no_sorting' +
    '&orderByFields=' + encodeURIComponent('no_sorting ASC') +
    '&returnGeometry=false&f=json';

  try {
    const data = await Promise.any([
      fetchArcGisJsonp(queryUrl, 12000),
      fetchWithCorsFallback(queryUrl, false, false, {
        directTimeoutMs: 10000,
        proxyTimeoutMs: 12000,
        cacheBust: true,
        validator: (d) => Boolean(d && Array.isArray(d.features) && d.features.length > 0)
      })
    ]);

    const rawFeatures = Array.isArray(data?.features) ? data.features : [];
    // Filter ganda di sisi klien agar tidak tercampur Papua Barat/Tengah/Pegunungan/Selatan
    const allFeatures = rawFeatures.filter((f) => {
      const prov = String(f?.attributes?.namaprovinsi || '').trim().toUpperCase();
      return prov === 'PAPUA';
    });
    if (allFeatures.length === 0) return null;

    // Ambil 1 idlaporan aktif terbaru
    const reportMeta = new Map();
    allFeatures.forEach((f) => {
      const a = f?.attributes || {};
      const repId = String(a.idlaporan || 'default');
      const scoreMs = Math.max(Number(a.waktupembuatan || 0), Number(a.waktuberakhir || 0));
      if (!reportMeta.has(repId) || scoreMs > reportMeta.get(repId)) {
        reportMeta.set(repId, scoreMs);
      }
    });

    let latestReportId = null;
    let latestScore = -1;
    reportMeta.forEach((sc, id) => {
      if (sc > latestScore) {
        latestScore = sc;
        latestReportId = id;
      }
    });

    const features = allFeatures
      .filter((f) => String(f?.attributes?.idlaporan || 'default') === latestReportId)
      .sort((a, b) => Number(a?.attributes?.no_sorting || 0) - Number(b?.attributes?.no_sorting || 0));

    const terjadiMap = new Map();
    const meluasMap = new Map();
    let startMs = 0;
    let endMs = 0;
    let madeMs = 0;

    features.forEach((f) => {
      const a = f?.attributes || {};
      const kabKot = String(a.namakotakab || '').trim();
      const distrik = String(a.namakecamatan || '').trim();
      const tipe = String(a.tipearea || '').toLowerCase();
      if (!kabKot || !distrik) return;

      if (a.waktuberlaku && (!startMs || a.waktuberlaku < startMs)) startMs = a.waktuberlaku;
      if (a.waktuberakhir && a.waktuberakhir > endMs) endMs = a.waktuberakhir;
      if (a.waktupembuatan && a.waktupembuatan > madeMs) madeMs = a.waktupembuatan;

      const targetMap = tipe.includes('meluas') ? meluasMap : terjadiMap;
      if (!targetMap.has(kabKot)) targetMap.set(kabKot, new Set());
      targetMap.get(kabKot).add(distrik);
    });

    if (terjadiMap.size === 0 && meluasMap.size === 0) return null;
    if (endMs && endMs < Date.now() - 10 * 60000) return null;

    const formatGroupLines = (groupMap) =>
      Array.from(groupMap.entries())
        .map(([kab, dSet]) => `${kab}: ${Array.from(dSet).join(', ')}`)
        .join(',\n');

    const dateObj = new Date(madeMs || startMs || Date.now());
    const tglStr = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jayapura',
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    }).format(dateObj);
    const madeClock = formatWitTimeHHMM(dateObj);
    const startClock = startMs ? formatWitTimeHHMM(new Date(startMs)) : madeClock;
    const endClock = endMs ? formatWitTimeHHMM(new Date(endMs)) : '';

    const lines = [];
    lines.push(
      `UPDATE Peringatan Dini Cuaca Wilayah Provinsi Papua tgl ${tglStr} pkl. ${madeClock} WIT berpotensi terjadi hujan dengan intensitas sedang hingga lebat yang dapat disertai kilat/petir dan angin kencang pada pkl ${startClock} WIT di`
    );
    if (terjadiMap.size > 0) {
      lines.push('');
      lines.push(formatGroupLines(terjadiMap));
    }
    if (meluasMap.size > 0) {
      lines.push('');
      lines.push('Dan dapat meluas ke wilayah');
      lines.push(formatGroupLines(meluasMap));
    }
    if (endClock) {
      lines.push('');
      lines.push(`Kondisi ini diperkirakan masih dapat berlangsung hingga pkl ${endClock} WIT`);
    }
    lines.push('Prakirawan BMKG - Papua');

    return {
      fullText: lines.join('\n'),
      effectiveMs: madeMs || startMs || Date.now(),
      expiresMs: endMs || 0,
      validUntil: endClock ? `s/d pkl ${endClock} WIT` : null,
      issuedLabel: `${tglStr}, ${madeClock} WIT`,
      reportId: latestReportId,
      origin: 'arcgis'
    };
  } catch (err) {
    return null;
  }
}

/**
 * Peringatan Dini Cuaca BMKG Nowcast Khusus Provinsi Papua (Halaman /91 + ArcGIS + RSS/CAP).
 */
async function fetchBmkgNowcastPapua() {
  const rssCandidates = [
    'https://www.bmkg.go.id/alerts/nowcast/id/rss.xml',
    'https://www.bmkg.go.id/alerts/nowcast/id'
  ];
  const collected = [];

  const [pageData, arcgisData, rssRes] = await Promise.all([
    fetchBmkgNowcastPagePapua(),
    fetchBmkgNowcastArcGisPapua(),
    (async () => {
      for (const rssUrl of rssCandidates) {
        try {
          const txt = await fetchWithCorsFallback(rssUrl, true, true, { cacheBust: true });
          if (txt) return txt;
        } catch (e) {
          // Coba kandidat berikutnya
        }
      }
      return '';
    })()
  ]);

  try {
    const parser = new DOMParser();
    let papuaItems = [];

    if (rssRes) {
      const rssDoc = parser.parseFromString(rssRes, 'text/xml');
      const items = xmlElements(rssDoc, 'item');
      papuaItems = items
        .filter((item) => {
          const title = xmlText(item, 'title');
          const desc = xmlText(item, 'description');
          const link = (xmlText(item, 'link') || xmlText(item, 'guid')).toLowerCase();
          const hasExcluded = /papua\s+(barat|tengah|pegunungan|selatan|barat\s+daya)/i.test(`${title} ${desc}`);
          if (hasExcluded) return false;
          return isStrictPapuaIndukText(title) || isStrictPapuaIndukText(desc) || /\/91[_-]/.test(link);
        })
        .sort((a, b) => {
          const ta = new Date(xmlText(a, 'pubDate') || 0).getTime() || 0;
          const tb = new Date(xmlText(b, 'pubDate') || 0).getTime() || 0;
          return tb - ta;
        });
    }

    const richTextObj = arcgisData || pageData || null;

    if (papuaItems.length > 0) {
      for (let i = 0; i < Math.min(papuaItems.length, 4); i++) {
        const item = papuaItems[i];
        const link = (xmlText(item, 'link') || xmlText(item, 'guid')).replace(/^http:\/\//i, 'https://').trim();
        const rssTitle = xmlText(item, 'title') || 'Peringatan Dini Cuaca BMKG Provinsi Papua';
        const rssDesc = xmlText(item, 'description');
        const pubDateStr = xmlText(item, 'pubDate');

        let capInfo = null;
        if (link && /^https?:\/\//i.test(link)) {
          try {
            const capText = await fetchWithCorsFallback(link, true, true, { cacheBust: true });
            const capDoc = parser.parseFromString(capText, 'text/xml');
            const infoNodes = xmlElements(capDoc, 'info');
            capInfo = infoNodes.find((n) => xmlText(n, 'language').toLowerCase().startsWith('id')) || infoNodes[0] || null;
          } catch (e) {
            // Fallback ke data RSS
          }
        }

        const headline = xmlText(capInfo, 'headline') || rssTitle;
        const eventName = xmlText(capInfo, 'event') || 'Peringatan Dini Cuaca';
        const capDesc = xmlText(capInfo, 'description') || rssDesc;
        const instruction = xmlText(capInfo, 'instruction');
        const rawWeb = xmlText(capInfo, 'web');
        const infographicUrl = /\.(jpg|jpeg|png|webp)(\?.*)?$/i.test(rawWeb) ? rawWeb : null;
        const effectiveStr = xmlText(capInfo, 'effective') || pubDateStr;
        const expiresStr = xmlText(capInfo, 'expires');

        const effectiveMs = effectiveStr ? new Date(effectiveStr).getTime() : Date.now();
        const expiresMs = expiresStr ? new Date(expiresStr).getTime() : 0;

        // Lewati peringatan cuaca yang sudah kedaluwarsa
        if (expiresMs && !isNaN(expiresMs) && expiresMs < Date.now()) continue;

        const capSev = xmlText(capInfo, 'severity').toLowerCase();
        const headEvt = `${headline} ${eventName}`.toLowerCase();
        let severity = 'Siaga';
        if (capSev === 'extreme' || /\bawas\b|\bsiklon\b|hujan\s+sangat\s+lebat/i.test(headEvt)) {
          severity = 'Awas';
        } else if (capSev === 'minor') {
          severity = 'Waspada';
        }

        const useRichText = Boolean(richTextObj && richTextObj.fullText);
        const finalSummary = useRichText ? richTextObj.fullText : (capDesc || `${eventName} berpotensi terjadi di wilayah Provinsi Papua.`);
        const untilMatch = String(finalSummary || capDesc || '').match(/hingga\s+(?:pkl\.?\s*)?([^.\n]*?\d{1,2}[:.]\d{2}\s*WIT)/i);

        const validUntilLabel = (useRichText && richTextObj.validUntil)
          ? richTextObj.validUntil
          : expiresMs
            ? `s/d pkl ${formatWitClock(new Date(expiresMs))}`
            : untilMatch && untilMatch[1]
              ? `s/d ${untilMatch[1].replace(/\s+/g, ' ').trim()}`
              : formatWitDateTime(new Date(isNaN(effectiveMs) ? Date.now() : effectiveMs));

        collected.push({
          id: `bmkg-nowcast-papua-${link || effectiveMs}-${headline.slice(0, 24)}`,
          source: 'BMKG Nowcast',
          category: 'weather',
          severity,
          title: headline,
          location: 'Provinsi Papua',
          lat: PAPUA_CENTER[0],
          lng: PAPUA_CENTER[1],
          radiusKm: null,
          noMapPin: true,
          infographicUrl,
          isFullRelease: useRichText,
          timestampMs: isNaN(effectiveMs) ? Date.now() : effectiveMs,
          issuedLabel: (useRichText && richTextObj.issuedLabel) || formatWitDateTime(new Date(isNaN(effectiveMs) ? Date.now() : effectiveMs)),
          timeLabel: validUntilLabel,
          summary: finalSummary,
          shortPreview: capDesc || finalSummary,
          advice: instruction || 'Waspadai hujan intensitas sedang hingga lebat yang dapat disertai kilat/petir, angin kencang, serta potensi banjir dan tanah longsor.',
          externalUrl: 'https://www.bmkg.go.id/peringatan-dini/curah-hujan/nowcasting/91',
          metrics: { event: eventName }
        });
        break;
      }
    } else if (richTextObj) {
      collected.push({
        id: `bmkg-nowcast-papua-live-${richTextObj.reportId || richTextObj.effectiveMs || Date.now()}`,
        source: 'BMKG Nowcast',
        category: 'weather',
        severity: 'Siaga',
        title: 'Peringatan Dini Cuaca Wilayah Provinsi Papua',
        location: 'Provinsi Papua',
        lat: PAPUA_CENTER[0],
        lng: PAPUA_CENTER[1],
        radiusKm: null,
        noMapPin: true,
        isFullRelease: true,
        timestampMs: richTextObj.effectiveMs || Date.now(),
        issuedLabel: richTextObj.issuedLabel || formatWitDateTime(new Date()),
        timeLabel: richTextObj.validUntil || formatWitDateTime(new Date()),
        summary: richTextObj.fullText,
        shortPreview: richTextObj.fullText,
        advice: 'Waspadai hujan intensitas sedang hingga lebat yang dapat disertai kilat/petir, angin kencang, serta potensi banjir dan tanah longsor.',
        externalUrl: 'https://www.bmkg.go.id/peringatan-dini/curah-hujan/nowcasting/91',
        metrics: { event: 'Peringatan Dini Cuaca' }
      });
    }

    return { items: collected, ok: Boolean(rssRes || arcgisData || pageData) };
  } catch (err) {
    console.warn('BMKG Nowcast Papua error:', err);
    return { items: [], ok: false };
  }
}

async function fetchUsgsPapua() {
  try {
    const startIso = new Date(Date.now() - MAX_HISTORY_SEISMIC_MS).toISOString();
    const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${encodeURIComponent(startIso)}&minlatitude=${PAPUA_STRICT_BOUNDS.minLat}&maxlatitude=${PAPUA_STRICT_BOUNDS.maxLat}&minlongitude=${PAPUA_STRICT_BOUNDS.minLng}&maxlongitude=${PAPUA_STRICT_BOUNDS.maxLng}&minmagnitude=2.5&orderby=time`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.disasterSyncStatus.usgs = 'ok';

    return (data.features || []).map((f) => {
      const [lng, lat, depthKm] = f.geometry.coordinates;
      const p = f.properties || {};
      const mag = Number(p.mag || 0);
      const dtMs = p.time || Date.now();
      const nearest = findNearestPapuaCity(lat, lng);

      let severity = 'Waspada';
      if (mag >= 6.0 || p.tsunami === 1) severity = 'Awas';
      else if (mag >= 4.8) severity = 'Siaga';

      return {
        id: `usgs-papua-${f.id}`,
        source: 'USGS Seismic',
        category: 'seismic',
        severity,
        title: `Gempa M ${mag.toFixed(1)} — Sekitar ${nearest.city.name}`,
        location: p.place || `${Math.round(nearest.distanceKm)} km dari ${nearest.city.name}`,
        lat,
        lng,
        radiusKm: Math.max(18, Math.round(mag * 9)),
        timestampMs: dtMs,
        timeLabel: formatWitDateTime(new Date(dtMs)),
        summary: `Kedalaman ${depthKm != null ? `${Math.round(depthKm)} km` : '—'} • Jarak ±${Math.round(nearest.distanceKm)} km dari ${nearest.city.name}.`,
        advice: 'Pantau pembaruan resmi BMKG/BPBD Provinsi Papua dan waspadai gempa susulan.',
        externalUrl: p.url || 'https://earthquake.usgs.gov/',
        metrics: { mag, depth: depthKm != null ? `${Math.round(depthKm)} km` : '—' }
      };
    });
  } catch (err) {
    console.warn('USGS Papua error:', err);
    state.disasterSyncStatus.usgs = 'error';
    return [];
  }
}

async function fetchGdacsPapua() {
  try {
    const fromDate = new Date(Date.now() - MAX_HISTORY_SEISMIC_MS).toISOString().slice(0, 10);
    const toDate = new Date().toISOString().slice(0, 10);
    const url = `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ,TC,FL,VO,DR&fromdate=${fromDate}&todate=${toDate}&alertlevel=Green;Orange;Red`;
    const data = await fetchWithCorsFallback(url, false);
    state.disasterSyncStatus.gdacs = 'ok';

    const feats = data?.features || [];
    const results = [];

    feats.forEach((f) => {
      const coords = f?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) return;
      const [lng, lat] = coords;
      if (!isStrictlyInPapuaRadius(lat, lng)) return;

      const p = f.properties || {};
      const dtMs = p.fromdate ? new Date(p.fromdate).getTime() : Date.now();
      if (isNaN(dtMs) || Date.now() - dtMs > MAX_HISTORY_SEISMIC_MS) return;

      const level = String(p.alertlevel || 'Green');
      const severity = level === 'Red' ? 'Awas' : level === 'Orange' ? 'Siaga' : 'Waspada';
      const typeMap = { EQ: 'Gempa Bumi', TC: 'Siklon Tropis', FL: 'Banjir', VO: 'Aktivitas Vulkanik', DR: 'Kekeringan' };
      const jenis = typeMap[p.eventtype] || 'Bencana Alam';

      results.push({
        id: `gdacs-papua-${p.eventtype}-${p.eventid}`,
        source: 'GDACS UN/EC',
        category: 'seismic',
        severity,
        title: `${jenis} (${level}) — ${p.name || 'Provinsi Papua'}`,
        location: p.country ? `${p.name || 'Provinsi Papua'}, ${p.country}` : 'Wilayah Provinsi Papua',
        lat,
        lng,
        radiusKm: level === 'Red' ? 35 : level === 'Orange' ? 24 : 16,
        timestampMs: dtMs,
        timeLabel: formatWitDateTime(new Date(dtMs)),
        summary: p.description || p.htmldescription || `Peringatan GDACS tingkat ${level} terdeteksi di radius Provinsi Papua.`,
        advice: 'Ikuti instruksi BPBD Provinsi Papua dan pantau informasi resmi.',
        externalUrl: p.url?.report || 'https://www.gdacs.org/',
        metrics: { alertLevel: level, eventType: jenis }
      });
    });

    return results;
  } catch (err) {
    console.warn('GDACS Papua error:', err);
    state.disasterSyncStatus.gdacs = 'error';
    return [];
  }
}

function deduplicateSeismicEvents(bmkgList, usgsList, gdacsList) {
  const merged = [];

  bmkgList.forEach((item) => {
    const existing = merged.find((m) =>
      Math.abs((m.timestampMs || 0) - (item.timestampMs || 0)) < 180000 &&
      haversineKm(m.lat, m.lng, item.lat, item.lng) < 85
    );

    if (!existing) {
      merged.push({ ...item, metrics: { ...(item.metrics || {}) } });
      return;
    }

    if ((SEVERITY_RANK[item.severity] ?? 9) < (SEVERITY_RANK[existing.severity] ?? 9)) {
      existing.severity = item.severity;
    }
    if (!existing.shakemapUrl && item.shakemapUrl) {
      existing.shakemapUrl = item.shakemapUrl;
    }

    const bestPotensi = existing.metrics?.potensi || item.metrics?.potensi || 'Gempa tektonik di sekitar Provinsi Papua';
    const bestDirasakan = (item.metrics?.dirasakan && item.metrics.dirasakan.length > (existing.metrics?.dirasakan || '').length)
      ? item.metrics.dirasakan
      : (existing.metrics?.dirasakan || '');
    const bestDepth = existing.metrics?.depth !== '—' ? existing.metrics?.depth : (item.metrics?.depth || '—');

    existing.metrics = { ...(existing.metrics || {}), depth: bestDepth, potensi: bestPotensi, dirasakan: bestDirasakan };
    existing.summary = `Kedalaman ${bestDepth} • ${bestPotensi}${bestDirasakan ? ` • Dirasakan: ${bestDirasakan}` : ''}.`;
  });

  usgsList.forEach((u) => {
    const isDup = merged.some((m) =>
      Math.abs((m.timestampMs || 0) - (u.timestampMs || 0)) < 180000 &&
      haversineKm(m.lat, m.lng, u.lat, u.lng) < 85
    );
    if (!isDup) merged.push(u);
  });

  gdacsList.forEach((g) => {
    const isDup = merged.some((m) =>
      Math.abs((m.timestampMs || 0) - (g.timestampMs || 0)) < 300000 &&
      haversineKm(m.lat, m.lng, g.lat, g.lng) < 85
    );
    if (!isDup) merged.push(g);
  });

  return merged.sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
}

async function fetchLiveDisastersPapua(isBackground = false) {
  if (state.autoSync.isSyncingDisaster) return;
  state.autoSync.isSyncingDisaster = true;

  const icon = document.getElementById('syncDisasterIcon');
  if (icon) icon.classList.add('animate-spin');

  try {
    const [bmkgTewsRes, bmkgNowcastRes, usgs, gdacs] = await Promise.all([
      fetchBmkgPapua(),
      fetchBmkgNowcastPapua(),
      fetchUsgsPapua(),
      fetchGdacsPapua()
    ]);

    state.disasterSyncStatus.bmkg = (bmkgTewsRes.ok || bmkgNowcastRes.ok) ? 'ok' : 'error';

    const mergedSeismic = deduplicateSeismicEvents(bmkgTewsRes.items, usgs, gdacs);
    const nowcastItems = bmkgNowcastRes.items;
    const now = Date.now();

    // Smart Diff HANYA memicu notifikasi untuk peringatan AKTIF (gempa <= 24 jam + BMKG Nowcast aktif)
    const activeCandidates = [
      ...mergedSeismic.filter((item) => !item.timestampMs || (now - item.timestampMs) <= ACTIVE_SEISMIC_MAX_AGE_MS),
      ...nowcastItems
    ];
    const newlyDetectedActive = activeCandidates.filter((item) => !seenAlertIds.has(item.id));

    liveSeismicDisasters = mergedSeismic;
    liveBmkgWeatherAlerts = nowcastItems;

    state.autoSync.lastDisasterSyncMs = now;
    state.autoSync.nextDisasterSyncMs = now + state.autoSync.disasterIntervalMin * 60000;

    if (state.autoSync.initialSeismicLoaded && newlyDetectedActive.length > 0) {
      handleNewAlertsDetected(newlyDetectedActive);
    } else {
      activeCandidates.forEach((item) => seenAlertIds.add(item.id));
    }
    state.autoSync.initialSeismicLoaded = true;

    if (typeof updateDisasterStatusDots === 'function') updateDisasterStatusDots();
    if (typeof renderDisasterViews === 'function') renderDisasterViews();
    updateAutoSyncUI();

    if (!isBackground) {
      const totalActive = getActiveAlerts().length;
      showToast(
        totalActive > 0
          ? `Sinkronisasi selesai: ${totalActive} peringatan aktif (≤24 jam) di Provinsi Papua.`
          : 'Sinkronisasi selesai: Provinsi Papua terpantau aman (0 peringatan aktif ≤24 jam).',
        totalActive > 0 ? 'warning' : 'success'
      );
    }
  } finally {
    state.autoSync.isSyncingDisaster = false;
    if (icon) icon.classList.remove('animate-spin');
  }
}

// =========================================================================
// 6. SMART DIFF, SUARA PERINGATAN LEMBUT (WEB AUDIO) & NOTIFIKASI DESKTOP
// =========================================================================
function playGentleAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    [523.25, 659.25].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.18);
      gain.gain.setValueAtTime(0.001, now + idx * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.18 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.18 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.18);
      osc.stop(now + idx * 0.18 + 0.38);
    });
  } catch (err) {
    console.warn('Web Audio tidak tersedia:', err);
  }
}

function handleNewAlertsDetected(newAlerts) {
  if (!newAlerts || newAlerts.length === 0) return;
  newAlerts.forEach((a) => seenAlertIds.add(a.id));

  const top = newAlerts[0];
  state.earlyWarningMinimized = false;
  showToast(`Peringatan Baru (${top.severity}): ${top.title}`, top.severity === 'Awas' ? 'danger' : 'warning');

  if (state.autoSync.soundEnabled) {
    playGentleAlertChime();
  }

  if (state.autoSync.desktopNotifEnabled && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(`PapuaGeoWeather • ${top.severity}`, {
        body: `${top.title}\n${top.summary}`,
        tag: top.id
      });
      n.onclick = () => {
        window.focus();
        if (typeof focusDisasterOnMap === 'function') focusDisasterOnMap(top.id);
        n.close();
      };
    } catch (err) {
      console.warn('Gagal mengirim notifikasi desktop:', err);
    }
  }
}

function updateSoundControlsUI() {
  const enabled = state.autoSync.soundEnabled;
  const offIcon = document.getElementById('iconSoundOff');
  const onIcon = document.getElementById('iconSoundOn');
  const quickBtn = document.getElementById('btnQuickSoundToggle');
  const popBtn = document.getElementById('btnPopoverSoundToggle');
  const statusText = document.getElementById('soundAlertStatus');

  if (offIcon && onIcon) {
    offIcon.classList.toggle('hidden', enabled);
    offIcon.classList.toggle('block', !enabled);
    onIcon.classList.toggle('hidden', !enabled);
    onIcon.classList.toggle('block', enabled);
  }
  if (quickBtn) {
    quickBtn.setAttribute('aria-pressed', String(enabled));
    quickBtn.title = enabled ? 'Suara Peringatan: Aktif (Klik untuk Bisukan)' : 'Suara Peringatan: Dibisukan (Klik untuk Aktifkan)';
  }
  if (popBtn) {
    popBtn.setAttribute('aria-pressed', String(enabled));
    popBtn.textContent = enabled ? 'Aktif' : 'Aktifkan';
    popBtn.className = enabled
      ? 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-amber-500 text-white border border-amber-500 transition cursor-pointer'
      : 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-amber-50 dark:hover:bg-amber-500/20 hover:text-amber-800 dark:hover:text-amber-300 transition cursor-pointer';
  }
  if (statusText) {
    statusText.textContent = enabled
      ? 'Aktif • Bunyi lembut saat terdeteksi kejadian baru'
      : 'Dibisukan (Mute) agar tidak mengagetkan';
  }
}

function updateDesktopNotifUI() {
  const btn = document.getElementById('btnToggleDesktopNotif');
  const status = document.getElementById('desktopNotifStatus');
  if (!btn || !status) return;

  if (!('Notification' in window)) {
    status.textContent = 'Browser tidak mendukung Notifikasi Desktop';
    btn.disabled = true;
    btn.classList.add('opacity-50', 'cursor-not-allowed');
    return;
  }

  if (Notification.permission === 'denied') {
    state.autoSync.desktopNotifEnabled = false;
    status.textContent = 'Diblokir di pengaturan browser Anda';
    btn.textContent = 'Diblokir';
    btn.setAttribute('aria-pressed', 'false');
    return;
  }

  const active = state.autoSync.desktopNotifEnabled && Notification.permission === 'granted';
  btn.setAttribute('aria-pressed', String(active));
  btn.textContent = active ? 'Aktif' : 'Aktifkan';
  btn.className = active
    ? 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-teal-600 text-white border border-teal-600 transition cursor-pointer shrink-0'
    : 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-teal-50 dark:hover:bg-teal-500/20 hover:text-teal-700 dark:hover:text-teal-300 transition cursor-pointer shrink-0';
  status.textContent = active
    ? 'Aktif • Pop-up muncul saat ada kejadian baru'
    : 'Nonaktif • Klik untuk izinkan';
}

// =========================================================================
// 7. ENGINE AUTO-SYNC DUAL-INTERVAL (MODE HEMAT + INSTANT RESUME)
// =========================================================================
function startAutoSyncEngine() {
  const now = Date.now();
  state.autoSync.nextDisasterSyncMs = now + state.autoSync.disasterIntervalMin * 60000;
  state.autoSync.nextWeatherSyncMs = now + state.autoSync.weatherIntervalMin * 60000;

  setInterval(() => {
    if (!state.autoSync.enabled) {
      updateAutoSyncUI();
      return;
    }

    if (state.autoSync.ecoMode && document.hidden) {
      state.autoSync.pausedByHidden = true;
      return;
    }

    const curr = Date.now();
    if (curr >= state.autoSync.nextDisasterSyncMs && !state.autoSync.isSyncingDisaster) {
      state.autoSync.nextDisasterSyncMs = curr + state.autoSync.disasterIntervalMin * 60000;
      fetchLiveDisastersPapua(true);
    }
    if (curr >= state.autoSync.nextWeatherSyncMs && !state.autoSync.isSyncingWeather) {
      state.autoSync.nextWeatherSyncMs = curr + state.autoSync.weatherIntervalMin * 60000;
      fetchLiveWeatherAllCities(true);
    }

    updateAutoSyncUI();
  }, 1000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.autoSync.enabled) {
      state.autoSync.pausedByHidden = false;
      const nowResume = Date.now();
      let triggered = false;
      if (nowResume - state.autoSync.lastDisasterSyncMs >= state.autoSync.disasterIntervalMin * 60000) {
        fetchLiveDisastersPapua(true);
        triggered = true;
      }
      if (nowResume - state.autoSync.lastWeatherSyncMs >= state.autoSync.weatherIntervalMin * 60000) {
        fetchLiveWeatherAllCities(true);
        triggered = true;
      }
      if (triggered) {
        showToast('Tab aktif kembali — data real-time Provinsi Papua langsung disegarkan (Mode Hemat).', 'info');
      }
      updateAutoSyncUI();
    }
  });
}

function updateAutoSyncUI() {
  const countdownEl = document.getElementById('autoSyncCountdown');
  const dotEl = document.getElementById('autoSyncDot');
  const btnEl = document.getElementById('btnAutoSyncMenu');
  const nextDisEl = document.getElementById('popoverNextDisaster');
  const nextWeaEl = document.getElementById('popoverNextWeather');
  const lastDisEl = document.getElementById('popoverLastDisaster');
  const lastWeaEl = document.getElementById('popoverLastWeather');

  if (!state.autoSync.enabled) {
    if (countdownEl) countdownEl.textContent = 'Jeda';
    if (dotEl) dotEl.className = 'w-2 h-2 rounded-full bg-slate-400 shrink-0';
    if (btnEl) {
      btnEl.className = 'touch-target flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 transition cursor-pointer';
    }
    if (nextDisEl) nextDisEl.textContent = 'Dijeda';
    if (nextWeaEl) nextWeaEl.textContent = 'Dijeda';
    return;
  }

  const now = Date.now();
  const remDis = Math.max(0, state.autoSync.nextDisasterSyncMs - now);
  const remWea = Math.max(0, state.autoSync.nextWeatherSyncMs - now);
  const isSyncingNow = state.autoSync.isSyncingDisaster || state.autoSync.isSyncingWeather;

  if (countdownEl) countdownEl.textContent = formatMmSs(remDis);
  if (dotEl) {
    dotEl.className = isSyncingNow
      ? 'w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0'
      : 'w-2 h-2 rounded-full bg-emerald-500 shrink-0';
  }
  if (btnEl) {
    btnEl.className = 'touch-target flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold bg-emerald-50/90 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-500/30 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 transition cursor-pointer';
  }
  if (nextDisEl) nextDisEl.textContent = formatMmSs(remDis);
  if (nextWeaEl) nextWeaEl.textContent = formatMmSs(remWea);
  if (lastDisEl && state.autoSync.lastDisasterSyncMs) {
    lastDisEl.textContent = `Terakhir: ${formatWitClock(new Date(state.autoSync.lastDisasterSyncMs))}`;
  }
  if (lastWeaEl && state.autoSync.lastWeatherSyncMs) {
    lastWeaEl.textContent = `Terakhir: ${formatWitClock(new Date(state.autoSync.lastWeatherSyncMs))}`;
  }
}