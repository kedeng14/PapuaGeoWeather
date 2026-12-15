// =========================================================================
// PapuaGeoWeather — Aplikasi Utama, Peta Leaflet, Inspector & Grafik
// Wilayah: Provinsi Papua (Induk — 9 Kab/Kota • Zona Waktu WIT / UTC+9)
// Catatan: Tanpa fitur Rute ETA; peringatan aktif ketat <= 24 jam terakhir.
// =========================================================================

// =========================================================================
// 1. INISIALISASI PETA LEAFLET & MULTI-BASEMAP (DEFAULT: TOPOGRAFI ESRI)
// =========================================================================
const tileProviders = {
  light: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
    attribution: '&copy; Esri, HERE, Garmin, OpenStreetMap contributors',
    maxZoom: 16
  }),
  lightReference: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 16,
    pane: 'overlayPane'
  }),
  dark: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
    attribution: '&copy; Esri, HERE, Garmin, OpenStreetMap contributors',
    maxZoom: 16
  }),
  darkReference: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 16,
    pane: 'overlayPane'
  }),
  satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
    maxZoom: 18
  }),
  topo: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
    attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, USGS',
    maxZoom: 18
  })
};

let map;
const layerGroups = {
  boundaries: L.layerGroup(),
  districtPolygons: L.layerGroup(),
  districtMarkers: L.layerGroup(),
  cities: L.layerGroup(),
  disasters: L.layerGroup(),
  papuaBox: L.layerGroup()
};

function initMap() {
  map = L.map('map', {
    center: PAPUA_CENTER,
    zoom: PAPUA_ZOOM,
    zoomControl: false,
    attributionControl: true
  });

  // Pane khusus agar poligon Distrik berada di atas batas Kab/Kota
  map.createPane('districtBoundaryPane');
  map.getPane('districtBoundaryPane').style.zIndex = 435;

  // Pane khusus agar zona peringatan dini selalu tampil di atas poligon wilayah
  map.createPane('bmkgAlertPane');
  map.getPane('bmkgAlertPane').style.zIndex = 460;

  setBasemap('topo');

  layerGroups.boundaries.addTo(map);
  layerGroups.districtPolygons.addTo(map);
  layerGroups.cities.addTo(map);
  layerGroups.districtMarkers.addTo(map);
  layerGroups.disasters.addTo(map);

  // Kotak batas radar pemantauan kebencanaan Provinsi Papua + Perairan ±100 km
  const boxRect = L.rectangle(
    [
      [PAPUA_STRICT_BOUNDS.minLat, PAPUA_STRICT_BOUNDS.minLng],
      [PAPUA_STRICT_BOUNDS.maxLat, PAPUA_STRICT_BOUNDS.maxLng]
    ],
    {
      color: '#f43f5e',
      weight: 1.5,
      dashArray: '6, 6',
      fillColor: '#f43f5e',
      fillOpacity: 0.04,
      interactive: false
    }
  );
  boxRect.bindTooltip('Area Radar Peringatan Dini Provinsi Papua + Perairan ±100 km', { sticky: true });
  layerGroups.papuaBox.addLayer(boxRect);

  map.on('mousemove', (e) => {
    const coordEl = document.getElementById('liveCoords');
    if (coordEl) {
      coordEl.textContent = `${e.latlng.lat.toFixed(4)},${e.latlng.lng.toFixed(4)}`;
    }
  });

  map.on('click', () => {
    document.getElementById('layerPopover')?.classList.add('hidden');
    document.getElementById('autoSyncPopover')?.classList.add('hidden');
    document.getElementById('btnLayers')?.setAttribute('aria-expanded', 'false');
    document.getElementById('btnAutoSyncMenu')?.setAttribute('aria-expanded', 'false');
  });

  map.on('zoomend', () => {
    renderCityMarkersLayer();
    renderDistrictMarkersLayer();
  });
}

function setBasemap(name) {
  state.basemap = name;
  Object.values(tileProviders).forEach((layer) => {
    if (map && map.hasLayer(layer)) map.removeLayer(layer);
  });

  if (map && tileProviders[name]) {
    tileProviders[name].addTo(map);
    if (name === 'light') tileProviders.lightReference.addTo(map);
    if (name === 'dark') tileProviders.darkReference.addTo(map);
  }

  document.querySelectorAll('.basemap-btn').forEach((btn) => {
    const active = btn.dataset.basemap === name;
    btn.className = active
      ? 'basemap-btn px-2.5 py-2 rounded-xl text-xs font-semibold border border-teal-600 bg-teal-50 dark:bg-teal-500/20 text-teal-800 dark:text-teal-300 transition cursor-pointer'
      : 'basemap-btn px-2.5 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer';
  });

  renderBoundariesLayer();
  renderDistrictPolygonsLayer();
}

// =========================================================================
// 2. RENDER POLIGON BATAS 9 KAB/KOTA & DRILL-DOWN LEVEL DISTRIK
// =========================================================================
function hasLoadedDistrictPolygons(cityId) {
  if (!cityId) return false;
  const entry = districtCacheByCity.get(cityId);
  return Boolean(entry && entry.districts.some((d) => Array.isArray(d.polygons) && d.polygons.length > 0));
}

function renderBoundariesLayer() {
  layerGroups.boundaries.clearLayers();
  if (!state.layers.boundaries || !papuaBoundaryGeoJson) return;

  // Warna garis batas mengikuti kecerahan basemap (bukan tema UI)
  const isDarkVisual = state.basemap === 'dark' || state.basemap === 'satellite';
  const strokeColor = state.basemap === 'satellite' ? '#2dd4bf' : isDarkVisual ? '#cbd5e1' : '#334155';
  const radarOn = typeof isRadarOverlayActive === 'function' && isRadarOverlayActive();

  const geoLayer = L.geoJSON(papuaBoundaryGeoJson, {
    style: (feature) => {
      const matchedCity = matchPapuaCityFromProps(feature.properties);
      const isSelected = matchedCity && matchedCity.id === state.selectedCityId;
      const hasDistPoly = isSelected && state.layers.districts && hasLoadedDistrictPolygons(state.selectedCityId);

      let fillColor = isDarkVisual ? '#1e293b' : '#94a3b8';
      let fillOpacity = radarOn ? 0 : 0.08;

      if (matchedCity) {
        const reading = getCityReading(matchedCity);
        if (reading.loaded) {
          fillColor = getWeatherMeta(reading.category).hex;
          fillOpacity = radarOn
            ? (isSelected ? 0.05 : 0)
            : (hasDistPoly ? 0.03 : isSelected ? 0.25 : 0.13);
        }
      }

      return {
        color: isSelected ? '#0d9488' : strokeColor,
        weight: isSelected ? 2.6 : 1.5,
        opacity: isSelected ? 1 : 0.88,
        dashArray: isSelected ? null : '4, 3',
        fillColor,
        fillOpacity
      };
    },
    onEachFeature: (feature, layer) => {
      const matchedCity = matchPapuaCityFromProps(feature.properties);
      if (!matchedCity) return;

      layer.on('mouseover', () => {
        layer.setStyle({ weight: 2.5, opacity: 1, fillOpacity: radarOn ? 0.08 : 0.25 });
        const r = getCityReading(matchedCity);
        const tip = r.loaded
          ? `<div class="font-semibold">${escapeHtml(matchedCity.name)}</div><div class="text-[11px] text-slate-300 font-mono">${r.temp}°C • ${escapeHtml(r.desc)} •${r.rain} mm/j</div>`
          : `<div class="font-semibold">${escapeHtml(matchedCity.name)}</div><div class="text-[11px] text-slate-300">Memuat cuaca...</div>`;
        layer.bindTooltip(tip, { sticky: true, className: 'papua-tooltip', direction: 'top' }).openTooltip();
      });

      layer.on('mouseout', () => geoLayer.resetStyle(layer));
      layer.on('click', () => selectCity(matchedCity.id, false));
    }
  });

  layerGroups.boundaries.addLayer(geoLayer);
}

function clearDistrictDrilldown() {
  state.selectedDistrictId = null;
  state.districtSearchQuery = '';
  state.districtLoadingCityId = null;
  state.districtPolygonProgress = { loaded: 0, total: 0 };
  layerGroups.districtPolygons.clearLayers();
  layerGroups.districtMarkers.clearLayers();
}

async function loadDistrictsForCity(city, shouldFitBounds = true) {
  if (!city) return;
  const cityId = city.id;
  const nowMs = Date.now();
  let cacheEntry = districtCacheByCity.get(cityId);

  if (cacheEntry && (nowMs - cacheEntry.weatherFetchedAt) < 15 * 60000) {
    state.districtLoadingCityId = null;
    renderBoundariesLayer();
    renderDistrictPolygonsLayer();
    renderDistrictMarkersLayer();
    renderCityMarkersLayer();
    if (shouldFitBounds) fitMapToDistrictLayer(cityId);
    if (state.selectedCityId === cityId && !state.selectedDistrictId) {
      renderDistrictListInInspector(city);
    }
    if (!cacheEntry.polygonsDone) {
      loadDistrictPolygonsInBackground(city, cacheEntry, shouldFitBounds);
    }
    return;
  }

  state.districtLoadingCityId = cityId;
  if (state.selectedCityId === cityId && !state.selectedDistrictId) {
    renderDistrictListInInspector(city);
  }

  try {
    let districts = cacheEntry?.districts;
    if (!districts || districts.length === 0) {
      districts = await fetchDistrictListForPapuaCity(city);
    }
    if (districts.length === 0) throw new Error('Daftar distrik kosong');

    // Batch Open-Meteo untuk seluruh Distrik dalam 1 Kab/Kota (Zona Waktu WIT)
    const lats = districts.map((d) => d.lat.toFixed(4)).join(',');
    const lngs = districts.map((d) => d.lng.toFixed(4)).join(',');
    const meteoUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m&hourly=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m&forecast_days=3&timezone=Asia\%2FJayapura`;  const mRes = await fetch(meteoUrl); if (mRes.ok) { const mJson = await mRes.json(); const mArr = Array.isArray(mJson) ? mJson : [mJson]; districts.forEach((d, idx) => { if (mArr[idx] && mArr[idx].current) { d.weather = { current: mArr[idx].current, hourly: mArr[idx].hourly \vert{}\vert{} null }; } }); }  cacheEntry = { cityId, districts, weatherFetchedAt: Date.now(), polygonsDone: Boolean(cacheEntry?.polygonsDone) }; districtCacheByCity.set(cityId, cacheEntry);  if (state.selectedCityId !== cityId) return;  state.districtLoadingCityId = null; renderDistrictMarkersLayer(); renderCityMarkersLayer();  if (state.selectedDistrictId) { const activeDist = districts.find((d) => d.id === state.selectedDistrictId); if (activeDist) openDistrictInspector(city, activeDist); } else { renderDistrictListInInspector(city); }  if (!cacheEntry.polygonsDone) { await loadDistrictPolygonsInBackground(city, cacheEntry, shouldFitBounds); } else { renderBoundariesLayer(); renderDistrictPolygonsLayer(); if (shouldFitBounds) fitMapToDistrictLayer(cityId); } } catch (err) { console.warn('Gagal memuat drill-down distrik:', err); if (state.selectedCityId === cityId) { state.districtLoadingCityId = null; renderDistrictListInInspector(city, true); } } }  async function loadDistrictPolygonsInBackground(city, cacheEntry, shouldFitBounds = true) { const targets = cacheEntry.districts.filter((d) => d.has_path && !d.polygons); const total = targets.length; if (total === 0) { cacheEntry.polygonsDone = true; renderBoundariesLayer(); renderDistrictPolygonsLayer(); if (shouldFitBounds && state.selectedCityId === city.id) fitMapToDistrictLayer(city.id); return; }  let completed = 0; state.districtPolygonProgress = { loaded: 0, total }; updateDistrictPolygonProgressUI(city.id);  for (let i = 0; i < targets.length; i += 6) { const batch = targets.slice(i, i + 6); await Promise.all(batch.map(async (dist) => { try { const polyJson = await fetchWilayahJson(`/paths/${dist.id}.json`);
        dist.polygons = extractLeafletPolygonsFromPayload(polyJson);
      } catch (e) {
        dist.polygons = [];
      } finally {
        completed++;
        if (state.selectedCityId === city.id) {
          state.districtPolygonProgress = { loaded: completed, total };
        }
      }
    }));

    if (state.selectedCityId === city.id) {
      renderBoundariesLayer();
      renderDistrictPolygonsLayer();
      updateDistrictPolygonProgressUI(city.id);
    }
  }

  cacheEntry.polygonsDone = true;
  if (state.selectedCityId === city.id) {
    state.districtPolygonProgress = { loaded: total, total };
    renderBoundariesLayer();
    renderDistrictPolygonsLayer();
    updateDistrictPolygonProgressUI(city.id);
    if (shouldFitBounds) fitMapToDistrictLayer(city.id);
  }
}

function updateDistrictPolygonProgressUI(cityId) {
  if (state.selectedCityId !== cityId) return;
  const badge = document.getElementById('districtPolyStatusBadge');
  if (!badge) return;
  const { loaded, total } = state.districtPolygonProgress;
  if (total > 0 && loaded < total) {
    badge.textContent = `Memuat batas ${loaded}/${total}...`;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function fitMapToDistrictLayer(cityId) {
  const entry = districtCacheByCity.get(cityId);
  if (!entry) return;
  const pts = [];
  entry.districts.forEach((d) => {
    if (Array.isArray(d.polygons) && d.polygons.length > 0) {
      d.polygons.forEach((polyRings) => {
        if (Array.isArray(polyRings[0])) {
          polyRings[0].forEach((pt) => pts.push(pt));
        }
      });
    } else {
      pts.push([d.lat, d.lng]);
    }
  });

  if (pts.length > 1) {
    const leftPad = state.leftPanelOpen && window.innerWidth >= 640 ? 400 : 30;
    const rightPad = state.inspectorOpen && window.innerWidth >= 640 ? 390 : 30;
    map.fitBounds(L.latLngBounds(pts), {
      paddingTopLeft: [leftPad, 90],
      paddingBottomRight: [rightPad, 55],
      maxZoom: 11
    });
  }
}

function renderDistrictPolygonsLayer() {
  layerGroups.districtPolygons.clearLayers();
  if (!state.layers.districts || !state.selectedCityId) return;

  const city = PAPUA_CITIES.find((c) => c.id === state.selectedCityId);
  const entry = districtCacheByCity.get(state.selectedCityId);
  if (!city || !entry) return;

  // Warna garis batas distrik mengikuti kecerahan basemap agar tetap tegas di Mode Gelap + Topografi
  const isDarkVisual = state.basemap === 'dark' || state.basemap === 'satellite';
  const defaultStroke = state.basemap === 'satellite' ? '#5eead4' : isDarkVisual ? '#e2e8f0' : '#1e293b';
  const radarOn = typeof isRadarOverlayActive === 'function' && isRadarOverlayActive();

  entry.districts.forEach((dist) => {
    if (!Array.isArray(dist.polygons) || dist.polygons.length === 0) return;
    const r = getDistrictReading(dist);
    const meta = getWeatherMeta(r.category);
    const isSel = state.selectedDistrictId === dist.id;

    const baseStyle = {
      pane: 'districtBoundaryPane',
      color: isSel ? '#0d9488' : defaultStroke,
      weight: isSel ? 2.8 : 1.4,
      opacity: isSel ? 1 : 0.9,
      fillColor: r.loaded ? meta.hex : '#94a3b8',
      fillOpacity: radarOn ? (isSel ? 0.12 : 0.02) : (isSel ? 0.38 : 0.22)
    };

    dist.polygons.forEach((polyRings) => {
      const polyLayer = L.polygon(polyRings, baseStyle);
      const tipHtml = r.loaded
        ? `<div class="font-bold">Distrik ${escapeHtml(dist.name)}</div><div class="text-[11px] text-slate-200 font-mono">${r.temp}°C • ${escapeHtml(r.desc)} •${r.rain} mm/j</div><div class="text-[10px] text-teal-300 mt-0.5">${escapeHtml(city.name)} • Klik untuk detail</div>`
        : `<div class="font-bold">Distrik ${escapeHtml(dist.name)}</div><div class="text-[11px] text-slate-300">${escapeHtml(city.name)}</div>`;

      polyLayer.bindTooltip(tipHtml, { sticky: true, className: 'papua-tooltip', direction: 'top' });
      polyLayer.on('mouseover', () => polyLayer.setStyle({
        weight: 2.6,
        opacity: 1,
        fillOpacity: radarOn ? (isSel ? 0.18 : 0.08) : (isSel ? 0.44 : 0.34)
      }));
      polyLayer.on('mouseout', () => polyLayer.setStyle(baseStyle));
      polyLayer.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        selectDistrict(city.id, dist.id, false);
      });
      layerGroups.districtPolygons.addLayer(polyLayer);
    });
  });
}

function renderDistrictMarkersLayer() {
  layerGroups.districtMarkers.clearLayers();
  if (!state.layers.districts || !state.selectedCityId) return;

  const city = PAPUA_CITIES.find((c) => c.id === state.selectedCityId);
  const entry = districtCacheByCity.get(state.selectedCityId);
  if (!city || !entry) return;

  const zoom = map ? map.getZoom() : PAPUA_ZOOM;
  const showLabels = zoom >= 10 || entry.districts.length <= 6;

  entry.districts.forEach((dist) => {
    const r = getDistrictReading(dist);
    const isSel = state.selectedDistrictId === dist.id;
    const showName = isSel || showLabels;

    const borderCls = isSel
      ? 'border-teal-600 ring-2 ring-teal-500/40 bg-teal-50 dark:bg-slate-900'
      : 'border-slate-300/95 dark:border-slate-600 bg-white/95 dark:bg-slate-900/95';

    const html = `
      <div class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border ${borderCls} shadow-sm text-[10px] font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap hover:scale-105 transition-transform cursor-pointer">
        ${getWeatherSvg(r.category, 12)}
        <span class="font-mono font-bold tabular-nums">${r.loaded ? `${r.temp}°` : '..'}</span>
        ${showName ? `<span class="text-[9.5px] font-semibold text-slate-700 dark:text-slate-200 border-l border-slate-200 dark:border-slate-700 pl-1 max-w-[95px] truncate">${escapeHtml(dist.name)}</span>` : ''}
      </div>`;

    const marker = L.marker([dist.lat, dist.lng], {
      icon: L.divIcon({ className: 'custom-district-icon', html, iconSize: [0, 0], iconAnchor: [20, 11] }),
      zIndexOffset: isSel ? 720 : 540
    });

    marker.bindTooltip(
      `<div class="font-bold">Distrik ${escapeHtml(dist.name)}</div><div class="text-[11px] text-slate-200 font-mono">${r.loaded ? `${r.temp}°C • ${escapeHtml(r.desc)} • ${r.rain} mm/j` : 'Memuat...'}</div>`,
      { direction: 'top', className: 'papua-tooltip' }
    );
    marker.on('click', (e) => {
      L.DomEvent.stopPropagation(e);
      selectDistrict(city.id, dist.id, false);
    });
    layerGroups.districtMarkers.addLayer(marker);
  });
}

// =========================================================================
// 3. RENDER MARKER, DAFTAR 9 WILAYAH, KPI & STATUS HEADER
// =========================================================================
function getFilteredCities() {
  const q = state.searchQuery.trim().toLowerCase();
  return PAPUA_CITIES.filter((c) => {
    const matchText = !q || c.name.toLowerCase().includes(q) || c.region.toLowerCase().includes(q);
    if (!matchText) return false;
    if (state.regionFilter !== 'all' && c.region !== state.regionFilter) return false;
    if (state.weatherFilter === 'all') return true;
    const r = getCityReading(c);
    return r.loaded && r.category === state.weatherFilter;
  });
}

function renderCityMarkersLayer() {
  layerGroups.cities.clearLayers();
  if (!state.layers.cities) return;

  const isDrilldownActive = Boolean(
    state.selectedCityId && state.layers.districts && districtCacheByCity.has(state.selectedCityId)
  );

  getFilteredCities().forEach((city) => {
    const r = getCityReading(city);
    const isSelected = state.selectedCityId === city.id;
    if (isSelected && isDrilldownActive) return;

    const isDimmed = isDrilldownActive && !isSelected;
    // Seluruh 9 Kab/Kota Papua menampilkan nama sejak zoom awal agar langsung informatif
    const showName = !isDimmed;
    const shortName = city.name.replace(/^Kab\.\s+/, '');

    const borderClass = isSelected
      ? 'border-teal-600 ring-2 ring-teal-500/35'
      : 'border-slate-200/95 dark:border-slate-700';

    const html = `
      <div class="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white/95 dark:bg-slate-900/95 border ${borderClass} shadow-md text-[11px] font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap cursor-pointer${isDimmed ? 'city-pill-dimmed' : 'hover:scale-105 transition-transform'}">
        ${getWeatherSvg(r.category, 14)}
        <span class="font-mono font-bold tabular-nums">${r.loaded ? `${r.temp}°` : '..'}</span>
        ${showName ? `<span class="text-[10px] font-semibold text-slate-700 dark:text-slate-200 border-l border-slate-200 dark:border-slate-700 pl-1">${escapeHtml(shortName)}</span>` : ''}
      </div>`;

    const marker = L.marker([city.lat, city.lng], {
      icon: L.divIcon({ className: 'custom-weather-icon', html, iconSize: [0, 0], iconAnchor: [28, 14] }),
      zIndexOffset: isSelected ? 600 : isDimmed ? 40 : 240
    });

    marker.bindTooltip(
      `<div class="font-semibold">${escapeHtml(city.name)}</div><div class="text-[11px] text-slate-300 font-mono">${r.loaded ? `${r.temp}°C • ${escapeHtml(r.desc)} • ${r.rain} mm/j` : 'Memuat...'}</div>`,
      { direction: 'top', className: 'papua-tooltip' }
    );
    marker.on('click', () => selectCity(city.id, false));
    layerGroups.cities.addLayer(marker);
  });
}

function renderCityList() {
  const container = document.getElementById('cityListContainer');
  if (!container) return;

  // Skeleton loader saat pemuatan perdana
  if (state.weatherStatus === 'loading' && liveWeatherByCity.size === 0) {
    container.innerHTML = Array.from({ length: 6 }).map(() => `
      <div class="p-3 rounded-xl bg-slate-100/90 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60 flex items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 flex-1">
          <div class="w-8 h-8 rounded-xl bg-slate-200 dark:bg-slate-700 skeleton-bar"></div>
          <div class="space-y-1.5 flex-1">
            <div class="h-3 w-28 rounded bg-slate-200 dark:bg-slate-700 skeleton-bar"></div>
            <div class="h-2.5 w-36 rounded bg-slate-200 dark:bg-slate-700 skeleton-bar"></div>
          </div>
        </div>
        <div class="h-5 w-10 rounded bg-slate-200 dark:bg-slate-700 skeleton-bar"></div>
      </div>`).join('');
    return;
  }

  // Error state dengan tombol Coba Lagi
  if (state.weatherStatus === 'error' && liveWeatherByCity.size === 0) {
    container.innerHTML = `
      <div class="p-5 text-center rounded-xl bg-rose-50/80 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800/60 space-y-2">
        <p class="text-xs font-bold text-rose-900 dark:text-rose-200">Gagal Memuat Data Cuaca Live</p>
        <p class="text-[11px] text-rose-800/90 dark:text-rose-300">Periksa koneksi internet Anda lalu coba muat ulang.</p>
        <button id="btnRetryWeatherList" type="button" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 transition cursor-pointer">Coba Lagi</button>
      </div>`;
    document.getElementById('btnRetryWeatherList')?.addEventListener('click', () => fetchLiveWeatherAllCities(false));
    return;
  }

  const filtered = getFilteredCities();
  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="p-6 text-center rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60">
        <p class="text-xs font-semibold text-slate-700 dark:text-slate-200">Tidak ada wilayah yang cocok</p>
        <p class="text-[11px] text-slate-600 dark:text-slate-300 mt-1">Ubah kata kunci pencarian, wilayah adat, atau filter cuaca.</p>
      </div>`;
    return;
  }

  container.innerHTML = filtered.map((city) => {
    const r = getCityReading(city);
    const meta = getWeatherMeta(r.category);
    const selected = state.selectedCityId === city.id;
    return `
      <button type="button" data-city-id="${city.id}"
        class="city-list-item w-full text-left p-2.5 rounded-xl border transition cursor-pointer flex items-center justify-between gap-2 ${
          selected
            ? 'bg-teal-50/90 dark:bg-teal-500/15 border-teal-500 shadow-sm'
            : 'bg-white/90 dark:bg-slate-800/65 border-slate-200/80 dark:border-slate-700/65 hover:border-teal-400'
        }">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-900 flex items-center justify-center shrink-0">
            ${getWeatherSvg(r.category, 18)}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <p class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(city.name)}</p>
              <span class="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 shrink-0">${escapeHtml(city.region)}</span>
            </div>
            <p class="text-[11px] text-slate-600 dark:text-slate-300 truncate mt-0.5">
              ${r.loaded ? `${escapeHtml(r.desc)} • ${r.rain} mm/j • Angin ${r.wind} km/j` : 'Memuat data Open-Meteo...'}
            </p>
          </div>
        </div>
        <div class="text-right shrink-0">
          <p class="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums">${r.loaded ? `${r.temp}°C` : '--'}</p>
          <span class="inline-block px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${meta.badgeBg} ${meta.badgeText}">${meta.label}</span>
        </div>
      </button>`;
  }).join('');

  container.querySelectorAll('.city-list-item').forEach((btn) => {
    btn.addEventListener('click', () => selectCity(btn.dataset.cityId, true));
  });
}

function updateWeatherStatusUI() {
  const badge = document.getElementById('liveHeaderBadge');
  const tsEl = document.getElementById('headerTimestamp');
  if (!badge || !tsEl) return;

  if (state.weatherStatus === 'loading') {
    badge.className = 'hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30';
    badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" aria-hidden="true"></span>Memuat Live...';
  } else if (state.weatherStatus === 'ok') {
    badge.className = 'hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30';
    badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true"></span>100% Live API';
    const clk = state.weatherUpdatedAt ? formatWitClock(state.weatherUpdatedAt) : '--:-- WIT';
    tsEl.textContent = `9 Kab/Kota Prov. Papua • Sinkron ${clk}`; } else { badge.className = 'hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-800 dark:text-rose-300 border border-rose-500/30'; badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-rose-500" aria-hidden="true"></span>Gangguan Koneksi'; } }  function updateKpiStrip() { let tempSum = 0; let loadedCount = 0; let rainCount = 0;  PAPUA_CITIES.forEach((c) => { const r = getCityReading(c); if (r.loaded) { loadedCount++; tempSum += r.temp; if (r.category === 'rain' \vert{}\vert{} r.category === 'storm') rainCount++; } });  const avgTempEl = document.getElementById('kpiAvgTemp'); const rainCountEl = document.getElementById('kpiRainCount'); const alertCountEl = document.getElementById('kpiAlertCount'); const badgeEl = document.getElementById('badgeDisasterCount');  if (avgTempEl) avgTempEl.textContent = loadedCount > 0 ? `${(tempSum / loadedCount).toFixed(1)}°C` : '--°C';
  if (rainCountEl) rainCountEl.textContent = loadedCount > 0 ? `${rainCount} / 9` : '-- / 9';  const activeAlerts = getActiveAlerts(); if (alertCountEl) alertCountEl.textContent = `${activeAlerts.length} Aktif`;
  if (badgeEl) {
    badgeEl.textContent = String(activeAlerts.length);
    badgeEl.className = activeAlerts.length > 0
      ? 'ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white leading-none tabular-nums'
      : 'ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white leading-none tabular-nums';
  }
}

function renderAllWeatherViews() {
  updateKpiStrip();
  renderBoundariesLayer();
  renderDistrictPolygonsLayer();
  renderDistrictMarkersLayer();
  renderCityMarkersLayer();
  renderCityList();

  if (state.selectedCityId) {
    const selCity = PAPUA_CITIES.find((c) => c.id === state.selectedCityId);
    if (selCity) {
      if (state.selectedDistrictId) {
        const entry = districtCacheByCity.get(selCity.id);
        const selDist = entry?.districts?.find((d) => d.id === state.selectedDistrictId);
        if (selDist) openDistrictInspector(selCity, selDist);
      } else if (state.inspectorOpen) {
        openCityInspector(selCity);
      }
    }
  }
  if (state.dashboardOpen) renderCharts();
}

// =========================================================================
// 4. RENDER PERINGATAN DINI, STATUS API & BANNER EARLY WARNING (<=24 JAM)
// =========================================================================
function updateDisasterStatusDots() {
  [
    { el: 'statusDotBmkg', key: 'bmkg', label: 'BMKG' },
    { el: 'statusDotUsgs', key: 'usgs', label: 'USGS' },
    { el: 'statusDotGdacs', key: 'gdacs', label: 'GDACS' },
    { el: 'statusDotMeteo', key: 'meteo', label: 'Cuaca' }
  ].forEach(({ el, key, label }) => {
    const node = document.getElementById(el);
    if (!node) return;
    const st = state.disasterSyncStatus[key];
    if (st === 'ok') {
      node.className = 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300';
      node.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>${label}`;
    } else if (st === 'error') {
      node.className = 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-rose-500/15 text-rose-800 dark:text-rose-300';
      node.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>${label}`;
    } else {
      node.className = 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200';
      node.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>${label}`;
    }
  });
}

function getFilteredDisasters() {
  return getWindowedAlerts().filter((d) => {
    const matchSev = state.disasterFilter === 'all' || d.severity === state.disasterFilter;
    const matchSrc = state.disasterSourceFilter === 'all' || d.category === state.disasterSourceFilter;
    return matchSev && matchSrc;
  });
}

function renderDisasterMapLayer() {
  layerGroups.disasters.clearLayers();
  if (!state.layers.disasters) return;

  getFilteredDisasters().forEach((d) => {
    if (d.noMapPin) return;

    const isHist = Boolean(d.isHistory);
    const color = isHist
      ? '#64748b'
      : d.severity === 'Awas'
        ? '#dc2626'
        : d.severity === 'Siaga'
          ? '#ea580c'
          : '#d97706';
    const pulseCls = isHist ? '' : (d.severity === 'Awas' ? 'pulse-red' : 'pulse-amber');

    if (d.radiusKm) {
      L.circle([d.lat, d.lng], {
        pane: 'bmkgAlertPane',
        radius: d.radiusKm * 1000,
        color,
        weight: isHist ? 1 : 1.5,
        dashArray: '5, 5',
        fillColor: color,
        fillOpacity: isHist ? 0.08 : 0.16,
        interactive: false
      }).addTo(layerGroups.disasters);
    }

    const iconSvg = d.category === 'weather'
      ? '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>'
      : '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

    const marker = L.marker([d.lat, d.lng], {
      icon: L.divIcon({
        className: 'custom-hazard-icon',
        html: `<div class="w-8 h-8 rounded-full flex items-center justify-center border-2 border-white shadow-lg cursor-pointer ${pulseCls}${isHist ? 'opacity-75' : ''}" style="background:${color}">${iconSvg}</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      }),
      zIndexOffset: isHist ? 620 : 760
    });

    marker.bindTooltip(
      `<div class="font-bold">${isHist ? 'RIWAYAT • ' : ''}${escapeHtml(d.severity.toUpperCase())} •${escapeHtml(d.source)}</div>
       <div class="text-[11px] text-slate-200">${escapeHtml(d.title)}</div>
       <div class="text-[10px] text-slate-300">${formatRelativeAgo(d.timestampMs)}</div>`,
      { direction: 'top', className: 'papua-tooltip' }
    );
    marker.on('click', () => openDisasterInspector(d));
    layerGroups.disasters.addLayer(marker);
  });
}

function renderDisasterList() {
  const container = document.getElementById('disasterListContainer');
  if (!container) return;

  const list = getFilteredDisasters();
  if (list.length === 0) {
    const winLabel = state.disasterWindowHours === 24
      ? '24 jam terakhir'
      : state.disasterWindowHours === 72
        ? '3 hari terakhir'
        : '7 hari terakhir';

    container.innerHTML = `
      <div class="p-4 text-center rounded-xl bg-emerald-50/85 dark:bg-emerald-950/35 border border-emerald-200/80 dark:border-emerald-800/50">
        <div class="w-9 h-9 mx-auto mb-2 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 flex items-center justify-center" aria-hidden="true">
          <i data-lucide="shield-check" class="w-5 h-5"></i>
        </div>
        <p class="text-xs font-bold text-emerald-900 dark:text-emerald-200">Provinsi Papua Terpantau Aman</p>
        <p class="text-[11px] text-emerald-800/90 dark:text-emerald-300/90 mt-1 leading-relaxed">
          Tidak ada gempa bumi (BMKG/USGS/GDACS) maupun cuaca ekstrem di daratan Papua &amp; perairan ±100 km dalam <strong>${winLabel}</strong> pada filter ini.
        </p>
      </div>`;
    refreshIcons();
    return;
  }

  container.innerHTML = list.map((d) => {
    const isHist = Boolean(d.isHistory);
    const badgeStyle = isHist
      ? 'bg-slate-500 text-white'
      : d.severity === 'Awas'
        ? 'bg-red-600 text-white'
        : d.severity === 'Siaga'
          ? 'bg-orange-500 text-white'
          : 'bg-amber-500 text-slate-950';

    const borderStyle = isHist
      ? 'border-slate-200 dark:border-slate-700/70 opacity-85'
      : d.severity === 'Awas'
        ? 'border-red-300 dark:border-red-800/70'
        : d.severity === 'Siaga'
          ? 'border-orange-300 dark:border-orange-800/70'
          : 'border-amber-300 dark:border-amber-800/60';

    return `
      <button type="button" data-disaster-id="${escapeHtml(d.id)}"
        class="disaster-list-item w-full text-left p-3 rounded-xl bg-white/95 dark:bg-slate-800/70 border ${borderStyle} hover:shadow-md transition cursor-pointer space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider ${badgeStyle}">${isHist ? 'Riwayat' : escapeHtml(d.severity)}</span>
            <span class="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">${escapeHtml(d.source)}</span>
          </div>
          <span class="font-mono text-[10px] text-slate-600 dark:text-slate-300 shrink-0">${formatRelativeAgo(d.timestampMs)}</span>
        </div>
        <p class="text-xs font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(d.title)}</p>
        <p class="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-3">${escapeHtml(d.shortPreview || d.summary)}</p>
      </button>`;
  }).join('');

  container.querySelectorAll('.disaster-list-item').forEach((btn) => {
    btn.addEventListener('click', () => focusDisasterOnMap(btn.dataset.disasterId));
  });
}

function renderEarlyWarningBanner() {
  const wrapper = document.getElementById('earlyWarningWrapper');
  if (!wrapper) return;

  // Banner Early Warning HANYA menampilkan peringatan AKTIF (<= 24 jam)
  const alerts = getActiveAlerts();
  if (alerts.length === 0) {
    wrapper.innerHTML = '';
    return;
  }

  const top = alerts[0];
  const isAwas = top.severity === 'Awas';
  const isSiaga = top.severity === 'Siaga';

  const isWide = window.innerWidth >= 640;
  const usedLeft = isWide && state.leftPanelOpen ? 404 : 12;
  const usedRight = isWide && state.inspectorOpen ? 390 : 12;
  const forceCompact = isWide && (window.innerWidth - usedLeft - usedRight) < 430;

  if (state.earlyWarningMinimized || forceCompact) {
    const pillBg = isAwas
      ? 'bg-red-600 text-white'
      : isSiaga
        ? 'bg-orange-500 text-white'
        : 'bg-amber-500 text-slate-950';

    wrapper.innerHTML = `
      <button id="btnExpandEw" type="button" aria-label="Buka ringkasan Early Warning Provinsi Papua"
        class="pointer-events