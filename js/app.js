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
      coordEl.textContent = `${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)}`;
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
      const matchedCity = matchPapuaCityFromProps(feature.properties, feature);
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
      const matchedCity = matchPapuaCityFromProps(feature.properties, feature);
      if (!matchedCity) return;

      layer.on('mouseover', () => {
        layer.setStyle({ weight: 2.5, opacity: 1, fillOpacity: radarOn ? 0.08 : 0.25 });
        const r = getCityReading(matchedCity);
        const tip = r.loaded
          ? `<div class="font-semibold">${escapeHtml(matchedCity.name)}</div><div class="text-[11px] text-slate-300 font-mono">${r.temp}°C • ${escapeHtml(r.desc)} • ${r.rain} mm/j</div>`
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
    const meteoUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m&hourly=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m&forecast_days=3&timezone=Asia%2FJayapura`;

    const mRes = await fetch(meteoUrl);
    if (mRes.ok) {
      const mJson = await mRes.json();
      const mArr = Array.isArray(mJson) ? mJson : [mJson];
      districts.forEach((d, idx) => {
        if (mArr[idx] && mArr[idx].current) {
          d.weather = { current: mArr[idx].current, hourly: mArr[idx].hourly || null };
        }
      });
    }

    cacheEntry = {
      cityId,
      districts,
      weatherFetchedAt: Date.now(),
      polygonsDone: Boolean(cacheEntry?.polygonsDone)
    };
    districtCacheByCity.set(cityId, cacheEntry);

    if (state.selectedCityId !== cityId) return;

    state.districtLoadingCityId = null;
    renderDistrictMarkersLayer();
    renderCityMarkersLayer();

    if (state.selectedDistrictId) {
      const activeDist = districts.find((d) => d.id === state.selectedDistrictId);
      if (activeDist) openDistrictInspector(city, activeDist);
    } else {
      renderDistrictListInInspector(city);
    }

    if (!cacheEntry.polygonsDone) {
      await loadDistrictPolygonsInBackground(city, cacheEntry, shouldFitBounds);
    } else {
      renderBoundariesLayer();
      renderDistrictPolygonsLayer();
      if (shouldFitBounds) fitMapToDistrictLayer(cityId);
    }
  } catch (err) {
    console.warn('Gagal memuat drill-down distrik:', err);
    if (state.selectedCityId === cityId) {
      state.districtLoadingCityId = null;
      renderDistrictListInInspector(city, true);
    }
  }
}

async function loadDistrictPolygonsInBackground(city, cacheEntry, shouldFitBounds = true) {
  const targets = cacheEntry.districts.filter((d) => d.has_path && !d.polygons);
  const total = targets.length;
  if (total === 0) {
    cacheEntry.polygonsDone = true;
    renderBoundariesLayer();
    renderDistrictPolygonsLayer();
    if (shouldFitBounds && state.selectedCityId === city.id) fitMapToDistrictLayer(city.id);
    return;
  }

  let completed = 0;
  state.districtPolygonProgress = { loaded: 0, total };
  updateDistrictPolygonProgressUI(city.id);

  for (let i = 0; i < targets.length; i += 6) {
    const batch = targets.slice(i, i + 6);
    await Promise.all(batch.map(async (dist) => {
      try {
        const polyJson = await fetchWilayahJson(`/paths/${dist.id}.json`);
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
        ? `<div class="font-bold">Distrik ${escapeHtml(dist.name)}</div><div class="text-[11px] text-slate-200 font-mono">${r.temp}°C • ${escapeHtml(r.desc)} • ${r.rain} mm/j</div><div class="text-[10px] text-teal-300 mt-0.5">${escapeHtml(city.name)} • Klik untuk detail</div>`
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
  const zoom = map ? map.getZoom() : PAPUA_ZOOM;
  const applyJayapuraOffset = zoom <= 9;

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

    const pillHtml = `
      <div class="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white/95 dark:bg-slate-900/95 border ${borderClass} shadow-md text-[11px] font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap cursor-pointer ${isDimmed ? 'city-pill-dimmed' : 'hover:scale-105 transition-transform'}">
        ${getWeatherSvg(r.category, 14)}
        <span class="font-mono font-bold tabular-nums">${r.loaded ? `${r.temp}°` : '..'}</span>
        ${showName ? `<span class="text-[10px] font-semibold text-slate-700 dark:text-slate-200 border-l border-slate-200 dark:border-slate-700 pl-1">${escapeHtml(shortName)}</span>` : ''}
      </div>`;

    const isOffsetLeft = applyJayapuraOffset && showName && city.id === 'kab-jayapura';
    const isOffsetRightUp = applyJayapuraOffset && showName && city.id === 'kota-jayapura';

    let html = pillHtml;
    let iconAnchor = [28, 14];
    let tooltipAnchor = [0, 0];

    if (isOffsetLeft || isOffsetRightUp) {
      const dotColor = isSelected ? 'bg-teal-600' : 'bg-slate-600 dark:bg-slate-200';
      const wrapperStyle = isOffsetLeft
        ? 'left: -6px; top: 0px; transform: translate(-100%, -50%);'
        : 'left: 6px; top: -10px; transform: translateY(-50%);';

      html = `
        <div class="relative" style="width:0;height:0;">
          <span aria-hidden="true" class="pointer-events-none absolute w-1.5 h-1.5 rounded-full ${dotColor} ring-1 ring-white dark:ring-slate-900 shadow-sm" style="left:-3px;top:-3px;"></span>
          <div class="absolute" style="${wrapperStyle}">
            ${pillHtml}
          </div>
        </div>`;

      iconAnchor = [0, 0];
      tooltipAnchor = isOffsetLeft ? [-58, -14] : [70, -24];
    }

    const marker = L.marker([city.lat, city.lng], {
      icon: L.divIcon({
        className: 'custom-weather-icon',
        html,
        iconSize: [0, 0],
        iconAnchor,
        tooltipAnchor
      }),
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
    tsEl.textContent = `9 Kab/Kota Prov. Papua • Sinkron ${clk}`;
  } else {
    badge.className = 'hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-800 dark:text-rose-300 border border-rose-500/30';
    badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-rose-500" aria-hidden="true"></span>Gangguan Koneksi';
  }
}

function updateKpiStrip() {
  let tempSum = 0;
  let loadedCount = 0;
  let rainCount = 0;

  PAPUA_CITIES.forEach((c) => {
    const r = getCityReading(c);
    if (r.loaded) {
      loadedCount++;
      tempSum += r.temp;
      if (r.category === 'rain' || r.category === 'storm') rainCount++;
    }
  });

  const avgTempEl = document.getElementById('kpiAvgTemp');
  const rainCountEl = document.getElementById('kpiRainCount');
  const alertCountEl = document.getElementById('kpiAlertCount');
  const badgeEl = document.getElementById('badgeDisasterCount');

  if (avgTempEl) avgTempEl.textContent = loadedCount > 0 ? `${(tempSum / loadedCount).toFixed(1)}°C` : '--°C';
  if (rainCountEl) rainCountEl.textContent = loadedCount > 0 ? `${rainCount} / 9` : '-- / 9';

  const activeAlerts = getActiveAlerts();
  if (alertCountEl) alertCountEl.textContent = `${activeAlerts.length} Aktif`;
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
        html: `<div class="w-8 h-8 rounded-full flex items-center justify-center border-2 border-white shadow-lg cursor-pointer ${pulseCls} ${isHist ? 'opacity-75' : ''}" style="background:${color}">${iconSvg}</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      }),
      zIndexOffset: isHist ? 620 : 760
    });

    marker.bindTooltip(
      `<div class="font-bold">${isHist ? 'RIWAYAT • ' : ''}${escapeHtml(d.severity.toUpperCase())} • ${escapeHtml(d.source)}</div>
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
        class="pointer-events-auto inline-flex items-center gap-2 px-3.5 py-2 rounded-full ${pillBg} text-xs font-bold shadow-lg cursor-pointer hover:brightness-110 transition">
        <span class="w-2.5 h-2.5 rounded-full bg-white siren-blink" aria-hidden="true"></span>
        <span>EARLY WARNING PAPUA (${alerts.length})</span>
        <i data-lucide="chevron-down" aria-hidden="true" class="w-3.5 h-3.5"></i>
      </button>`;

    document.getElementById('btnExpandEw').addEventListener('click', () => {
      if (forceCompact) {
        focusDisasterOnMap(top.id);
      } else {
        state.earlyWarningMinimized = false;
        renderEarlyWarningBanner();
      }
    });
    refreshIcons();
    return;
  }

  const cardTheme = isAwas
    ? 'bg-red-600/95 dark:bg-red-700/95 border-red-300/60 ew-glow-red text-white'
    : isSiaga
      ? 'bg-orange-500/95 dark:bg-orange-600/95 border-orange-200/70 ew-glow-amber text-white'
      : 'bg-amber-500/95 dark:bg-amber-600/95 border-amber-200/70 ew-glow-amber text-slate-950 dark:text-white';

  const lampColor = isAwas || isSiaga ? 'bg-white' : 'bg-red-600 dark:bg-white';

  wrapper.innerHTML = `
    <div class="pointer-events-auto max-w-2xl w-full rounded-2xl border px-3.5 py-2.5 backdrop-blur-md flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 ${cardTheme}">
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-8 h-8 rounded-xl bg-black/15 flex items-center justify-center shrink-0" aria-hidden="true">
          <span class="w-3 h-3 rounded-full ${lampColor} siren-blink"></span>
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="text-[10px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded bg-black/20">EARLY WARNING • ${escapeHtml(top.severity.toUpperCase())}</span>
            <span class="text-[10px] font-semibold opacity-95">${escapeHtml(top.source)} • ${alerts.length} Aktif (≤24j)</span>
          </div>
          <p class="text-xs font-bold truncate mt-0.5">${escapeHtml(top.title)}</p>
        </div>
      </div>
      <div class="flex items-center gap-1.5 shrink-0 ml-auto">
        <button id="btnEwFocus" type="button"
          class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-white text-slate-900 hover:bg-slate-100 shadow-sm transition cursor-pointer">
          ${top.noMapPin ? 'Baca Detail' : 'Lihat di Peta'}
        </button>
        <button id="btnEwMinimize" type="button" aria-label="Perkecil banner peringatan"
          class="p-1.5 rounded-xl bg-black/15 hover:bg-black/25 transition cursor-pointer">
          <i data-lucide="minus" aria-hidden="true" class="w-4 h-4"></i>
        </button>
      </div>
    </div>`;

  document.getElementById('btnEwFocus').addEventListener('click', () => focusDisasterOnMap(top.id));
  document.getElementById('btnEwMinimize').addEventListener('click', () => {
    state.earlyWarningMinimized = true;
    renderEarlyWarningBanner();
  });
  refreshIcons();
}

function renderDisasterViews() {
  updateKpiStrip();
  renderDisasterMapLayer();
  renderDisasterList();
  renderEarlyWarningBanner();
  if (state.dashboardOpen) renderCharts();
}

function focusDisasterOnMap(disasterId) {
  const target = getWindowedAlerts().find((d) => d.id === disasterId);
  if (!target) return;
  if (target.noMapPin) {
    map.flyTo(PAPUA_CENTER, PAPUA_ZOOM, { duration: 0.6 });
  } else {
    map.flyTo([target.lat, target.lng], 9, { duration: 0.7 });
  }
  openDisasterInspector(target);
}

// =========================================================================
// 5. RIGHT SLIDE-OVER INSPECTOR (KAB/KOTA, DISTRIK & PERINGATAN)
// =========================================================================
function syncFloatingLayoutPositions() {
  const header = document.getElementById('mainHeader');
  if (header) {
    const offsetPx = Math.max(74, Math.round(header.getBoundingClientRect().height) + 20);
    document.documentElement.style.setProperty('--ui-top-offset', `${offsetPx}px`);
  }

  const coordBar = document.getElementById('bottomCoordBar');
  const ewWrap = document.getElementById('earlyWarningWrapper');
  const mapControls = document.getElementById('mapControlsRight');
  const radarDock = document.getElementById('radarFloatingDock');

  if (coordBar) {
    coordBar.classList.toggle('sm:left-[404px]', state.leftPanelOpen);
    coordBar.classList.toggle('sm:left-3', !state.leftPanelOpen);
  }
  if (mapControls) {
    mapControls.classList.toggle('sm:right-[390px]', state.inspectorOpen);
    mapControls.classList.toggle('sm:right-3', !state.inspectorOpen);
  }
  if (ewWrap) {
    ewWrap.classList.toggle('sm:left-[404px]', state.leftPanelOpen);
    ewWrap.classList.toggle('sm:left-3', !state.leftPanelOpen);
    ewWrap.classList.toggle('sm:right-[390px]', state.inspectorOpen);
    ewWrap.classList.toggle('sm:right-3', !state.inspectorOpen);
  }
  if (radarDock) {
    radarDock.style.bottom = window.innerWidth >= 768 ? '60px' : '16px';
  }

  if (getActiveAlerts().length > 0) renderEarlyWarningBanner();
}

function openInspectorDrawer() {
  state.inspectorOpen = true;
  const drawer = document.getElementById('inspectorDrawer');
  drawer.classList.remove('drawer-exit', 'translate-x-[120%]');
  drawer.classList.add('drawer-enter');
  if (window.innerWidth < 1024 && state.leftPanelOpen) toggleLeftPanel(false);
  syncFloatingLayoutPositions();
}

function closeInspectorDrawer() {
  state.inspectorOpen = false;
  const drawer = document.getElementById('inspectorDrawer');
  drawer.classList.remove('drawer-enter');
  drawer.classList.add('drawer-exit', 'translate-x-[120%]');

  if (state.selectedCityId !== null || state.selectedDistrictId !== null) {
    state.selectedCityId = null;
    clearDistrictDrilldown();
    renderBoundariesLayer();
    renderCityMarkersLayer();
    renderCityList();
  }

  // Kembalikan kamera peta ke tampilan penuh Provinsi Papua
  if (map) {
    map.flyTo(PAPUA_CENTER, PAPUA_ZOOM, { duration: 0.65 });
  }

  syncFloatingLayoutPositions();
}

function selectCity(cityId, shouldFly = true) {
  const city = PAPUA_CITIES.find((c) => c.id === cityId);
  if (!city) return;

  const isChangingCity = state.selectedCityId !== cityId;
  state.selectedCityId = cityId;
  state.selectedDistrictId = null;
  if (isChangingCity) {
    state.districtSearchQuery = '';
    layerGroups.districtPolygons.clearLayers();
    layerGroups.districtMarkers.clearLayers();
  }

  if (shouldFly && !hasLoadedDistrictPolygons(cityId)) {
    map.flyTo([city.lat, city.lng], Math.max(map.getZoom(), 9), { duration: 0.65 });
  }

  renderBoundariesLayer();
  renderCityMarkersLayer();
  renderCityList();
  openCityInspector(city);

  if (state.layers.districts) {
    loadDistrictsForCity(city, true);
  }
}

function selectDistrict(cityId, districtId, shouldFly = true) {
  const city = PAPUA_CITIES.find((c) => c.id === cityId);
  const entry = districtCacheByCity.get(cityId);
  const district = entry?.districts?.find((d) => d.id === districtId);
  if (!city || !district) return;

  state.selectedCityId = cityId;
  state.selectedDistrictId = districtId;

  if (shouldFly) {
    if (Array.isArray(district.polygons) && district.polygons.length > 0 && Array.isArray(district.polygons[0][0])) {
      const leftPad = state.leftPanelOpen && window.innerWidth >= 640 ? 400 : 30;
      const rightPad = state.inspectorOpen && window.innerWidth >= 640 ? 390 : 30;
      map.fitBounds(L.latLngBounds(district.polygons[0][0]), {
        paddingTopLeft: [leftPad, 95],
        paddingBottomRight: [rightPad, 60],
        maxZoom: 12
      });
    } else {
      map.flyTo([district.lat, district.lng], Math.max(map.getZoom(), 11), { duration: 0.55 });
    }
  }

  renderDistrictPolygonsLayer();
  renderDistrictMarkersLayer();
  openDistrictInspector(city, district);
}

function renderDistrictListInInspector(city, isError = false) {
  const container = document.getElementById('inspectorDistrictsSection');
  if (!container) return;

  if (!state.layers.districts) {
    container.innerHTML = `
      <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/75 dark:border-slate-700/70 text-center space-y-2">
        <p class="text-[11px] text-slate-600 dark:text-slate-300">Lapisan Drill-down Distrik sedang dinonaktifkan di menu Layers.</p>
        <button id="btnEnableDistrictsInline" type="button" class="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-teal-600 text-white hover:bg-teal-700 transition cursor-pointer">Aktifkan Drill-down Distrik</button>
      </div>`;
    document.getElementById('btnEnableDistrictsInline')?.addEventListener('click', () => {
      state.layers.districts = true;
      const chk = document.getElementById('toggleLayerDistricts');
      if (chk) chk.checked = true;
      loadDistrictsForCity(city, true);
    });
    return;
  }

  if (state.districtLoadingCityId === city.id) {
    container.innerHTML = `
      <div class="p-3.5 rounded-xl bg-teal-50/75 dark:bg-teal-950/30 border border-teal-200/80 dark:border-teal-800/50 space-y-2">
        <div class="flex items-center gap-2">
          <i data-lucide="loader-2" aria-hidden="true" class="w-4 h-4 text-teal-600 dark:text-teal-400 animate-spin shrink-0"></i>
          <p class="text-xs font-bold text-teal-900 dark:text-teal-200">Memuat Distrik &amp; Batas Wilayah...</p>
        </div>
        <div class="space-y-1.5">
          <div class="h-7 rounded-lg bg-teal-200/50 dark:bg-teal-900/40 skeleton-bar"></div>
          <div class="h-7 rounded-lg bg-teal-200/50 dark:bg-teal-900/40 skeleton-bar"></div>
        </div>
      </div>`;
    refreshIcons();
    return;
  }

  const entry = districtCacheByCity.get(city.id);
  if (isError || !entry || entry.districts.length === 0) {
    container.innerHTML = `
      <div class="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-center justify-between gap-2">
        <p class="text-[11px] text-amber-900 dark:text-amber-200">Data distrik sedang tidak dapat dijangkau.</p>
        <button id="btnRetryDistricts" type="button" class="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-amber-600 text-white hover:bg-amber-700 transition cursor-pointer shrink-0">Coba Lagi</button>
      </div>`;
    document.getElementById('btnRetryDistricts')?.addEventListener('click', () => loadDistrictsForCity(city, true));
    return;
  }

  const allDists = entry.districts;
  const rainCount = allDists.filter((d) => {
    const r = getDistrictReading(d);
    return r.loaded && (r.category === 'rain' || r.category === 'storm');
  }).length;

  const q = state.districtSearchQuery.trim().toLowerCase();
  const filtered = allDists.filter((d) => !q || d.name.toLowerCase().includes(q));
  const { loaded, total } = state.districtPolygonProgress;
  const showProgress = total > 0 && loaded < total;

  container.innerHTML = `
    <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h3 class="text-xs font-bold text-slate-900 dark:text-white">Cuaca Per Distrik (${allDists.length})</h3>
          <p class="text-[10px] text-slate-600 dark:text-slate-300">
            ${rainCount > 0 ? `<strong class="text-teal-700 dark:text-teal-300">${rainCount} distrik hujan</strong> • ` : 'Seluruh distrik terpantau kering • '}Klik untuk detail
          </p>
        </div>
        <span id="districtPolyStatusBadge" class="${showProgress ? '' : 'hidden'} px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-teal-100 dark:bg-teal-500/20 text-teal-800 dark:text-teal-300 shrink-0">
          Memuat batas ${loaded}/${total}...
        </span>
      </div>

      <div class="relative">
        <i data-lucide="search" aria-hidden="true" class="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"></i>
        <input id="districtSearchInput" type="text" aria-label="Cari distrik di ${escapeHtml(city.name)}" value="${escapeHtml(state.districtSearchQuery)}" placeholder="Cari distrik di ${escapeHtml(city.name)}..."
          class="w-full pl-8 pr-2.5 py-1.5 text-[11px] rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-500" />
      </div>

      <div class="max-h-56 overflow-y-auto thin-scroll space-y-1 pr-0.5">
        ${filtered.length === 0
          ? `<p class="text-[11px] text-center py-3 text-slate-500 dark:text-slate-400">Distrik tidak ditemukan.</p>`
          : filtered.map((d) => {
              const r = getDistrictReading(d);
              const meta = getWeatherMeta(r.category);
              return `
                <button type="button" data-district-id="${escapeHtml(d.id)}"
                  class="district-row-btn w-full text-left px-2.5 py-2 rounded-lg bg-white/95 dark:bg-slate-900/75 border border-slate-200/75 dark:border-slate-700/65 hover:border-teal-400 transition cursor-pointer flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-6 h-6 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">${getWeatherSvg(r.category, 14)}</span>
                    <div class="min-w-0">
                      <p class="text-[11px] font-bold text-slate-900 dark:text-white truncate">Distrik ${escapeHtml(d.name)}</p>
                      <p class="text-[10px] text-slate-600 dark:text-slate-300 truncate">${r.loaded ? `${escapeHtml(r.desc)} • ${r.rain} mm/j` : 'Memuat...'}</p>
                    </div>
                  </div>
                  <div class="text-right shrink-0 flex items-center gap-1.5">
                    <span class="font-mono text-xs font-bold text-slate-900 dark:text-white tabular-nums">${r.loaded ? `${r.temp}°` : '--'}</span>
                    <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${meta.badgeBg} ${meta.badgeText}">${meta.shortLabel}</span>
                  </div>
                </button>`;
            }).join('')
        }
      </div>
    </div>`;

  const searchEl = document.getElementById('districtSearchInput');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      state.districtSearchQuery = e.target.value;
      const pos = e.target.selectionStart;
      renderDistrictListInInspector(city);
      const nextInput = document.getElementById('districtSearchInput');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(pos, pos);
      }
    });
  }

  container.querySelectorAll('.district-row-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectDistrict(city.id, btn.dataset.districtId, true));
  });
  refreshIcons();
}

function openCityInspector(city) {
  const r = getCityReading(city);
  const meta = getWeatherMeta(r.category);
  const live = liveWeatherByCity.get(city.id);

  document.getElementById('inspectorBadge').textContent = city.type === 'kota' ? 'Kota' : 'Kabupaten';
  document.getElementById('inspectorBadge').className = 'px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-teal-100 dark:bg-teal-500/20 text-teal-800 dark:text-teal-300 shrink-0';
  document.getElementById('inspectorTitle').textContent = city.name;

  document.getElementById('inspectorBody').innerHTML = `
    <div class="p-4 rounded-2xl bg-gradient-to-br from-slate-50 to-teal-50/75 dark:from-slate-800 dark:to-teal-950/35 border border-slate-200/80 dark:border-slate-700/70">
      <div class="flex items-center justify-between">
        <div>
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${meta.badgeBg} ${meta.badgeText}">${meta.label}</span>
          <p class="font-mono text-4xl font-extrabold text-slate-900 dark:text-white mt-1.5 tabular-nums">${r.loaded ? `${r.temp}°C` : '--°C'}</p>
          <p class="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-0.5">${escapeHtml(r.desc)}</p>
        </div>
        <div class="w-16 h-16 rounded-2xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-700 flex items-center justify-center shadow-sm">
          ${getWeatherSvg(r.category, 38)}
        </div>
      </div>
      <p class="text-[10px] font-mono text-slate-600 dark:text-slate-300 mt-3 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
        Wilayah Adat ${escapeHtml(city.region)} • ${city.lat.toFixed(4)}, ${city.lng.toFixed(4)}
      </p>
    </div>

    <div class="grid grid-cols-3 gap-2">
      <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
        <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Curah Hujan</p>
        <p class="font-mono text-sm font-bold text-sky-700 dark:text-sky-300 mt-0.5">${r.loaded ? `${r.rain} mm/j` : '--'}</p>
      </div>
      <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
        <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Kelembapan</p>
        <p class="font-mono text-sm font-bold text-slate-900 dark:text-white mt-0.5">${r.loaded ? `${r.humidity}%` : '--'}</p>
      </div>
      <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
        <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Angin</p>
        <p class="font-mono text-sm font-bold text-slate-900 dark:text-white mt-0.5">${r.loaded ? `${r.wind} km/j` : '--'}</p>
      </div>
    </div>

    <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/75 dark:border-slate-700/70">
      <div class="flex items-center justify-between mb-2">
        <h3 class="text-xs font-bold text-slate-800 dark:text-slate-100">Prakiraan 24 Jam ke Depan (Open-Meteo)</h3>
        <span class="text-[10px] font-mono text-slate-600 dark:text-slate-300">WIT</span>
      </div>
      <div class="relative h-36 w-full">
        <canvas id="inspectorHourlyCanvas"></canvas>
      </div>
    </div>

    <div id="inspectorDistrictsSection"></div>`;

  openInspectorDrawer();
  renderInspectorHourlyChart(live);
  renderDistrictListInInspector(city);
}

function openDistrictInspector(city, district) {
  const r = getDistrictReading(district);
  const meta = getWeatherMeta(r.category);
  const parentR = getCityReading(city);

  document.getElementById('inspectorBadge').textContent = 'Distrik';
  document.getElementById('inspectorBadge').className = 'px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-indigo-100 dark:bg-indigo-500/20 text-indigo-800 dark:text-indigo-300 shrink-0';
  document.getElementById('inspectorTitle').textContent = `Distrik ${district.name}`;

  document.getElementById('inspectorBody').innerHTML = `
    <button id="btnBackToParentCity" type="button"
      class="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 transition cursor-pointer">
      <span class="flex items-center gap-1.5 min-w-0">
        <i data-lucide="arrow-left" aria-hidden="true" class="w-3.5 h-3.5 shrink-0"></i>
        <span class="truncate">Kembali ke ${escapeHtml(city.name)}</span>
      </span>
      <span class="text-[10px] font-mono text-slate-600 dark:text-slate-300 shrink-0">${parentR.loaded ? `Pusat: ${parentR.temp}°C` : ''}</span>
    </button>

    <div class="p-4 rounded-2xl bg-gradient-to-br from-slate-50 to-indigo-50/70 dark:from-slate-800 dark:to-indigo-950/35 border border-slate-200/80 dark:border-slate-700/70">
      <div class="flex items-center justify-between">
        <div>
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${meta.badgeBg} ${meta.badgeText}">${meta.label}</span>
          <p class="font-mono text-4xl font-extrabold text-slate-900 dark:text-white mt-1.5 tabular-nums">${r.loaded ? `${r.temp}°C` : '--°C'}</p>
          <p class="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-0.5">${escapeHtml(r.desc)}</p>
        </div>
        <div class="w-16 h-16 rounded-2xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-700 flex items-center justify-center shadow-sm">
          ${getWeatherSvg(r.category, 38)}
        </div>
      </div>
      <p class="text-[10px] font-mono text-slate-600 dark:text-slate-300 mt-3 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
        ${escapeHtml(city.name)} • ${district.lat.toFixed(4)}, ${district.lng.toFixed(4)}
      </p>
    </div>

    <div class="grid grid-cols-3 gap-2">
      <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
        <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Curah Hujan</p>
        <p class="font-mono text-sm font-bold text-sky-700 dark:text-sky-300 mt-0.5">${r.loaded ? `${r.rain} mm/j` : '--'}</p>
      </div>
      <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
        <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Kelembapan</p>
        <p class="font-mono text-sm font-bold text-slate-900 dark:text-white mt-0.5">${r.loaded ? `${r.humidity}%` : '--'}</p>
      </div>
      <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
        <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Angin</p>
        <p class="font-mono text-sm font-bold text-slate-900 dark:text-white mt-0.5">${r.loaded ? `${r.wind} km/j` : '--'}</p>
      </div>
    </div>

    <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/75 dark:border-slate-700/70">
      <div class="flex items-center justify-between mb-2">
        <h3 class="text-xs font-bold text-slate-800 dark:text-slate-100">Prakiraan 24 Jam — Distrik ${escapeHtml(district.name)}</h3>
        <span class="text-[10px] font-mono text-slate-600 dark:text-slate-300">WIT</span>
      </div>
      <div class="relative h-36 w-full">
        <canvas id="inspectorHourlyCanvas"></canvas>
      </div>
    </div>

    <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 text-[11px] text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
      <span>Arah Angin: <strong class="text-slate-900 dark:text-white">${escapeHtml(r.windDir)}</strong></span>
      <span class="font-mono text-[10px]">Kode: ${escapeHtml(district.id)}</span>
    </div>`;

  document.getElementById('btnBackToParentCity').addEventListener('click', () => {
    state.selectedDistrictId = null;
    renderDistrictPolygonsLayer();
    renderDistrictMarkersLayer();
    fitMapToDistrictLayer(city.id);
    openCityInspector(city);
  });

  openInspectorDrawer();
  renderInspectorHourlyChart(district.weather);
  refreshIcons();
}

function renderInspectorHourlyChart(live) {
  const canvas = document.getElementById('inspectorHourlyCanvas');
  if (!canvas) return;
  if (state.charts.inspectorHourly) {
    state.charts.inspectorHourly.destroy();
    state.charts.inspectorHourly = null;
  }
  if (!live || !live.hourly || !live.hourly.time) return;

  const nowMs = Date.now();
  let startIdx = live.hourly.time.findIndex((t) => new Date(t + '+09:00').getTime() >= nowMs - 3600000);
  if (startIdx < 0) startIdx = 0;

  const sliceLen = Math.min(24, live.hourly.time.length - startIdx);
  const labels = [];
  const temps = [];
  const rains = [];

  for (let i = 0; i < sliceLen; i += 2) {
    const idx = startIdx + i;
    labels.push(live.hourly.time[idx].slice(11, 16));
    temps.push(live.hourly.temperature_2m[idx]);
    rains.push(live.hourly.precipitation[idx] || 0);
  }

  const isDark = state.theme === 'dark';
  const tickColor = isDark ? '#cbd5e1' : '#475569';
  const gridColor = isDark ? 'rgba(148,163,184,0.14)' : 'rgba(148,163,184,0.25)';

  state.charts.inspectorHourly = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          type: 'line',
          label: 'Suhu (°C)',
          data: temps,
          borderColor: '#d97706',
          backgroundColor: '#d97706',
          borderWidth: 2,
          tension: 0.35,
          pointRadius: 2.5,
          yAxisID: 'y'
        },
        {
          type: 'bar',
          label: 'Hujan (mm)',
          data: rains,
          backgroundColor: 'rgba(13, 148, 136, 0.6)',
          borderRadius: 4,
          yAxisID: 'y1'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tickColor, font: { size: 9, family: 'JetBrains Mono' } }, grid: { display: false } },
        y: { position: 'left', ticks: { color: tickColor, font: { size: 9 } }, grid: { color: gridColor } },
        y1: { position: 'right', min: 0, suggestedMax: 8, ticks: { color: '#0d9488', font: { size: 9 } }, grid: { display: false } }
      }
    }
  });
}

function openDisasterInspector(d) {
  const isHist = Boolean(d.isHistory);
  const badgeEl = document.getElementById('inspectorBadge');
  badgeEl.textContent = isHist ? 'Riwayat' : d.severity;
  badgeEl.className = isHist
    ? 'px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider bg-slate-600 text-white shrink-0'
    : d.severity === 'Awas'
      ? 'px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider bg-red-600 text-white shrink-0'
      : d.severity === 'Siaga'
        ? 'px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider bg-orange-500 text-white shrink-0'
        : 'px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider bg-amber-500 text-slate-950 shrink-0';

  document.getElementById('inspectorTitle').textContent = d.source;

  const isNowcast = d.source === 'BMKG Nowcast';
  const headerBoxClass = isHist
    ? 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700'
    : d.severity === 'Awas'
      ? 'bg-red-50/80 dark:bg-red-950/35 border-red-200 dark:border-red-800/60'
      : d.severity === 'Siaga'
        ? 'bg-orange-50/85 dark:bg-orange-950/35 border-orange-200 dark:border-orange-800/60'
        : 'bg-amber-50/85 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/60';

  const metaCardsHtml = isNowcast
    ? `
      <div class="grid grid-cols-2 gap-2">
        <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
          <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Cakupan Wilayah</p>
          <p class="text-xs font-bold text-slate-900 dark:text-white mt-0.5">Provinsi Papua</p>
        </div>
        <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
          <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Masa Berlaku</p>
          <p class="font-mono text-xs font-bold text-orange-700 dark:text-orange-300 mt-0.5">${escapeHtml(d.timeLabel)}</p>
        </div>
      </div>`
    : `
      <div class="grid grid-cols-2 gap-2">
        <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
          <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Koordinat</p>
          <p class="font-mono text-xs font-bold text-slate-900 dark:text-white mt-0.5">${d.lat.toFixed(3)}, ${d.lng.toFixed(3)}</p>
        </div>
        <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
          <p class="text-[10px] font-semibold text-slate-600 dark:text-slate-300">Waktu (WIT)</p>
          <p class="font-mono text-xs font-bold text-slate-900 dark:text-white mt-0.5">${escapeHtml(d.timeLabel)}</p>
        </div>
      </div>`;

  const nowcastFooterHtml = isNowcast
    ? `
      <div class="pt-1.5 border-t border-black/10 dark:border-white/10 flex items-center justify-between gap-2 flex-wrap">
        ${!d.isFullRelease
          ? `<button id="btnRetryFullBmkg" type="button" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-orange-600 text-white hover:bg-orange-700 transition cursor-pointer"><i data-lucide="refresh-cw" aria-hidden="true" class="w-3.5 h-3.5"></i><span>Muat Rilis Lengkap</span></button>`
          : `<span class="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">Rilis lengkap BMKG Papua</span>`}
        <button id="btnCopyBmkgRelease" type="button"
          class="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white/90 dark:bg-slate-900/90 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-white transition cursor-pointer">
          <i data-lucide="copy" aria-hidden="true" class="w-3.5 h-3.5"></i>
          <span>Salin Rilis</span>
        </button>
      </div>`
    : '';

  document.getElementById('inspectorBody').innerHTML = `
    <div class="p-3.5 rounded-2xl border space-y-2.5 ${headerBoxClass}">
      <div class="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-700 dark:text-slate-300">
        <span class="font-bold">${escapeHtml(d.source)}${isHist ? ' • Arsip >24 Jam' : ''}</span>
        <span class="truncate">${escapeHtml(d.issuedLabel || formatRelativeAgo(d.timestampMs))}</span>
      </div>
      <h3 class="text-sm font-extrabold text-slate-900 dark:text-white leading-snug">${escapeHtml(d.title)}</h3>
      <div class="max-h-72 overflow-y-auto thin-scroll pr-1 text-xs text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-line">${escapeHtml(d.summary)}</div>
      ${nowcastFooterHtml}
    </div>

    ${metaCardsHtml}

    ${d.infographicUrl ? `
      <div class="space-y-1.5">
        <p class="text-[11px] font-bold text-slate-700 dark:text-slate-200">Infografik Peringatan Dini BMKG</p>
        <img src="${escapeHtml(d.infographicUrl)}" alt="Infografik Peringatan Dini Cuaca BMKG Papua" class="w-full rounded-xl border border-slate-200 dark:border-slate-700" loading="lazy" onerror="this.parentElement.style.display='none'" />
      </div>` : ''}

    <div class="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 space-y-1">
      <p class="text-[11px] font-bold text-amber-900 dark:text-amber-300">Panduan Mitigasi &amp; Keselamatan</p>
      <p class="text-xs text-amber-950/90 dark:text-amber-100 leading-relaxed">${escapeHtml(d.advice)}</p>
    </div>

    ${d.shakemapUrl ? `
      <div class="space-y-1.5">
        <p class="text-[11px] font-bold text-slate-700 dark:text-slate-200">Peta Guncangan (Shakemap BMKG)</p>
        <img src="${escapeHtml(d.shakemapUrl)}" alt="Shakemap BMKG" class="w-full rounded-xl border border-slate-200 dark:border-slate-700" loading="lazy" onerror="this.parentElement.style.display='none'" />
      </div>` : ''}

    ${d.externalUrl ? `
      <a href="${escapeHtml(d.externalUrl)}" target="_blank" rel="noopener noreferrer"
        class="w-full inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-bold bg-slate-900 dark:bg-teal-600 text-white hover:opacity-90 transition">
        <span>${isNowcast ? 'Buka Halaman Nowcasting BMKG Papua' : `Buka Sumber Resmi (${escapeHtml(d.source)})`}</span>
        <i data-lucide="external-link" aria-hidden="true" class="w-3.5 h-3.5"></i>
      </a>` : ''}`;

  document.getElementById('btnCopyBmkgRelease')?.addEventListener('click', () => copyTextToClipboard(d.summary));
  document.getElementById('btnRetryFullBmkg')?.addEventListener('click', async () => {
    const [arc, pg] = await Promise.all([fetchBmkgNowcastArcGisPapua(), fetchBmkgNowcastPagePapua()]);
    const rich = arc || pg;
    if (rich && rich.fullText) {
      d.summary = rich.fullText;
      d.isFullRelease = true;
      if (rich.validUntil) d.timeLabel = rich.validUntil;
      if (rich.issuedLabel) d.issuedLabel = rich.issuedLabel;
      renderDisasterList();
      openDisasterInspector(d);
      showToast('Rilis lengkap BMKG Papua berhasil dimuat.', 'success');
    } else {
      showToast('Server rilis lengkap BMKG sedang sibuk. Coba beberapa saat lagi.', 'warning');
    }
  });

  openInspectorDrawer();
  refreshIcons();
}

// =========================================================================
// 6. DASHBOARD GRAFIK ANALITIK (CHART.JS — SELURUH 9 KAB/KOTA PAPUA)
// =========================================================================
function renderCharts() {
  const isDark = state.theme === 'dark';
  const textColor = isDark ? '#cbd5e1' : '#334155';
  const gridColor = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(148, 163, 184, 0.25)';

  // 1. Combo Bar + Line Chart: Suhu & Curah Hujan seluruh 9 Kab/Kota Provinsi Papua
  const ctxTR = document.getElementById('chartTempRain');
  if (state.charts.tempRain) state.charts.tempRain.destroy();

  const labels = [];
  const temps = [];
  const rains = [];
  PAPUA_CITIES.forEach((c) => {
    const r = getCityReading(c);
    labels.push(c.name.replace(/^Kab\.\s+/, '').replace(/^Kepulauan\s+/, 'Kep. '));
    temps.push(r.loaded ? r.temp : 0);
    rains.push(r.loaded ? r.rain : 0);
  });

  state.charts.tempRain = new Chart(ctxTR, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          type: 'line',
          label: 'Suhu (°C)',
          data: temps,
          borderColor: '#d97706',
          backgroundColor: '#d97706',
          borderWidth: 2.5,
          tension: 0.35,
          pointRadius: 3.5,
          yAxisID: 'y'
        },
        {
          type: 'bar',
          label: 'Curah Hujan (mm/jam)',
          data: rains,
          backgroundColor: 'rgba(13, 148, 136, 0.72)',
          borderRadius: 6,
          yAxisID: 'y1'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: textColor, font: { size: 11 } } } },
      scales: {
        x: { ticks: { color: textColor, font: { size: 10 } }, grid: { display: false } },
        y: { position: 'left', ticks: { color: textColor, font: { size: 10 } }, grid: { color: gridColor } },
        y1: { position: 'right', min: 0, suggestedMax: 10, ticks: { color: '#0d9488', font: { size: 10 } }, grid: { display: false } }
      }
    }
  });

  // 2. Doughnut Chart: Proporsi Kondisi Cuaca 9 Wilayah
  const ctxWD = document.getElementById('chartWeatherDist');
  if (state.charts.weatherDist) state.charts.weatherDist.destroy();

  const counts = { clear: 0, cloudy: 0, rain: 0, storm: 0 };
  PAPUA_CITIES.forEach((c) => {
    const r = getCityReading(c);
    if (r.loaded && counts[r.category] != null) counts[r.category]++;
  });

  state.charts.weatherDist = new Chart(ctxWD, {
    type: 'doughnut',
    data: {
      labels: ['Cerah', 'Berawan', 'Hujan', 'Lebat/Petir'],
      datasets: [{
        data: [counts.clear, counts.cloudy, counts.rain, counts.storm],
        backgroundColor: ['#f59e0b', '#64748b', '#0ea5e9', '#4f46e5'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '62%',
      plugins: {
        legend: { position: 'bottom', labels: { color: textColor, boxWidth: 10, font: { size: 10 } } }
      }
    }
  });

  // 3. Bar Chart: Distribusi Peringatan Aktif (<=24 Jam) Provinsi Papua
  const ctxDB = document.getElementById('chartDisasterBar');
  if (state.charts.disasterBar) state.charts.disasterBar.destroy();

  const activeAlerts = getActiveAlerts();
  const sevCounts = {
    Awas: activeAlerts.filter((a) => a.severity === 'Awas').length,
    Siaga: activeAlerts.filter((a) => a.severity === 'Siaga').length,
    Waspada: activeAlerts.filter((a) => a.severity === 'Waspada').length
  };

  state.charts.disasterBar = new Chart(ctxDB, {
    type: 'bar',
    data: {
      labels: ['Awas', 'Siaga', 'Waspada'],
      datasets: [{
        label: 'Peringatan Aktif',
        data: [sevCounts.Awas, sevCounts.Siaga, sevCounts.Waspada],
        backgroundColor: ['#dc2626', '#ea580c', '#d97706'],
        borderRadius: 8
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: textColor, font: { size: 11, weight: 'bold' } }, grid: { display: false } },
        y: { beginAtZero: true, suggestedMax: 5, ticks: { stepSize: 1, color: textColor, font: { size: 10 } }, grid: { color: gridColor } }
      }
    }
  });
}

// =========================================================================
// 7. NAVIGASI TAB, PANEL, TEMA & EVENT LISTENERS
// =========================================================================
function switchTab(tabName) {
  state.activeTab = tabName;
  const sections = {
    wilayah: document.getElementById('tabContentWilayah'),
    bencana: document.getElementById('tabContentBencana')
  };

  Object.entries(sections).forEach(([key, el]) => {
    if (!el) return;
    el.classList.toggle('hidden', key !== tabName);
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.setAttribute('aria-selected', String(active));
    btn.className = active
      ? 'tab-btn touch-chip flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition cursor-pointer bg-white dark:bg-slate-700 text-teal-700 dark:text-teal-300 shadow-sm relative'
      : 'tab-btn touch-chip flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition cursor-pointer text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white relative';
  });
}

function toggleLeftPanel(forceState) {
  state.leftPanelOpen = typeof forceState === 'boolean' ? forceState : !state.leftPanelOpen;
  const panel = document.getElementById('leftPanel');
  const toggleBtn = document.getElementById('btnToggleLeftPanel');

  if (state.leftPanelOpen) {
    panel.classList.remove('drawer-exit', '-translate-x-[120%]');
    panel.classList.add('drawer-enter');
  } else {
    panel.classList.remove('drawer-enter');
    panel.classList.add('drawer-exit', '-translate-x-[120%]');
  }

  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(state.leftPanelOpen));
  syncFloatingLayoutPositions();
}

function toggleTheme() {
  state.theme = state.theme === 'light' ? 'dark' : 'light';
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  document.documentElement.classList.toggle('light', state.theme === 'light');

  if (state.basemap === 'light' || state.basemap === 'dark') {
    setBasemap(state.theme === 'dark' ? 'dark' : 'light');
  } else {
    renderBoundariesLayer();
    renderDistrictPolygonsLayer();
  }

  if (state.dashboardOpen) renderCharts();
  if (state.inspectorOpen && state.selectedCityId) {
    const city = PAPUA_CITIES.find((c) => c.id === state.selectedCityId);
    if (city) {
      const dist = state.selectedDistrictId
        ? districtCacheByCity.get(city.id)?.districts?.find((d) => d.id === state.selectedDistrictId)
        : null;
      renderInspectorHourlyChart(dist ? dist.weather : liveWeatherByCity.get(city.id));
    }
  }
}

function setForecastHorizon(hours) {
  state.horizon = Number(hours);

  document.querySelectorAll('.horizon-btn').forEach((btn) => {
    const active = Number(btn.dataset.horizon) === state.horizon;
    btn.setAttribute('aria-pressed', String(active));
    btn.className = active
      ? 'horizon-btn px-2.5 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer bg-teal-600 text-white shadow-sm'
      : 'horizon-btn px-2.5 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800';
  });

  document.querySelectorAll('.horizon-btn-mobile').forEach((btn) => {
    const active = Number(btn.dataset.horizon) === state.horizon;
    btn.setAttribute('aria-pressed', String(active));
    btn.className = active
      ? 'horizon-btn-mobile touch-chip px-2 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer bg-teal-600 text-white shadow-sm'
      : 'horizon-btn-mobile touch-chip px-2 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800';
  });

  renderAllWeatherViews();
}

function bindEvents() {
  // Sidebar & Inspector
  document.getElementById('btnToggleLeftPanel').addEventListener('click', () => toggleLeftPanel());
  document.getElementById('btnCloseInspector').addEventListener('click', closeInspectorDrawer);

  // Theme & Basemap Popover
  document.getElementById('btnThemeToggle').addEventListener('click', toggleTheme);
  document.getElementById('btnLayers').addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('autoSyncPopover').classList.add('hidden');
    document.getElementById('btnAutoSyncMenu')?.setAttribute('aria-expanded', 'false');
    const lp = document.getElementById('layerPopover');
    const isNowOpen = !lp.classList.toggle('hidden');
    document.getElementById('btnLayers')?.setAttribute('aria-expanded', String(isNowOpen));
  });

  document.querySelectorAll('.basemap-btn').forEach((btn) => {
    btn.addEventListener('click', () => setBasemap(btn.dataset.basemap));
  });

  // Layer Toggles
  document.getElementById('toggleLayerBoundaries').addEventListener('change', (e) => {
    state.layers.boundaries = e.target.checked;
    renderBoundariesLayer();
  });
  document.getElementById('toggleLayerDistricts').addEventListener('change', (e) => {
    state.layers.districts = e.target.checked;
    if (!e.target.checked) {
      state.selectedDistrictId = null;
      layerGroups.districtPolygons.clearLayers();
      layerGroups.districtMarkers.clearLayers();
      renderBoundariesLayer();
      renderCityMarkersLayer();
      if (state.selectedCityId) {
        const c = PAPUA_CITIES.find((x) => x.id === state.selectedCityId);
        if (c) openCityInspector(c);
      }
    } else if (state.selectedCityId) {
      const c = PAPUA_CITIES.find((x) => x.id === state.selectedCityId);
      if (c) loadDistrictsForCity(c, true);
    }
  });
  document.getElementById('toggleLayerCities').addEventListener('change', (e) => {
    state.layers.cities = e.target.checked;
    renderCityMarkersLayer();
  });
  document.getElementById('toggleLayerDisasters').addEventListener('change', (e) => {
    state.layers.disasters = e.target.checked;
    renderDisasterMapLayer();
  });
  document.getElementById('toggleLayerPapuaBox').addEventListener('change', (e) => {
    state.layers.papuaBox = e.target.checked;
    if (e.target.checked) layerGroups.papuaBox.addTo(map);
    else map.removeLayer(layerGroups.papuaBox);
  });

  // Map Zoom & Reset
  document.getElementById('btnZoomIn').addEventListener('click', () => map.zoomIn());
  document.getElementById('btnZoomOut').addEventListener('click', () => map.zoomOut());
  document.getElementById('btnResetView').addEventListener('click', () => map.flyTo(PAPUA_CENTER, PAPUA_ZOOM, { duration: 0.7 }));

  // Tabs (2 Tab: 9 Wilayah & Peringatan)
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Forecast Horizon Buttons
  document.querySelectorAll('.horizon-btn, .horizon-btn-mobile').forEach((btn) => {
    btn.addEventListener('click', () => setForecastHorizon(btn.dataset.horizon));
  });

  // Search Input & Tombol Clear Cepat
  const searchInput = document.getElementById('searchCityInput');
  const clearSearchBtn = document.getElementById('btnClearSearch');
  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    clearSearchBtn.classList.toggle('hidden', state.searchQuery.length === 0);
    renderCityList();
    renderCityMarkersLayer();
  });
  clearSearchBtn.addEventListener('click', () => {
    state.searchQuery = '';
    searchInput.value = '';
    clearSearchBtn.classList.add('hidden');
    searchInput.focus();
    renderCityList();
    renderCityMarkersLayer();
  });

  // Filter Wilayah Adat (Mamta / Tabi & Saireri)
  document.querySelectorAll('.rfilter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.regionFilter = chip.dataset.rfilter;
      document.querySelectorAll('.rfilter-chip').forEach((c) => {
        const active = c.dataset.rfilter === state.regionFilter;
        c.setAttribute('aria-pressed', String(active));
        c.className = active
          ? 'rfilter-chip py-1.5 px-2 rounded-lg text-[11px] font-semibold bg-white dark:bg-slate-700 text-teal-800 dark:text-teal-300 shadow-sm cursor-pointer transition'
          : 'rfilter-chip py-1.5 px-2 rounded-lg text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer transition';
      });
      renderCityList();
      renderCityMarkersLayer();
    });
  });

  // Filter Kondisi Cuaca
  document.querySelectorAll('.wfilter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.weatherFilter = chip.dataset.wfilter;
      document.querySelectorAll('.wfilter-chip').forEach((c) => {
        const active = c.dataset.wfilter === state.weatherFilter;
        c.setAttribute('aria-pressed', String(active));
        c.className = active
          ? 'wfilter-chip touch-chip shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-900 text-white dark:bg-teal-500 dark:text-slate-950 cursor-pointer transition'
          : 'wfilter-chip touch-chip shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer transition';
      });
      renderCityList();
      renderCityMarkersLayer();
    });
  });

  // Filter Rentang Waktu Peringatan (24 Jam / 3 Hari / 7 Hari)
  document.querySelectorAll('.dwindow-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.disasterWindowHours = Number(btn.dataset.dwindow);
      document.querySelectorAll('.dwindow-chip').forEach((b) => {
        const active = Number(b.dataset.dwindow) === state.disasterWindowHours;
        b.setAttribute('aria-pressed', String(active));
        b.className = active
          ? 'dwindow-chip py-1 px-1.5 rounded-md text-[10px] font-bold bg-white dark:bg-slate-700 text-teal-800 dark:text-teal-300 shadow-sm cursor-pointer transition'
          : 'dwindow-chip py-1 px-1.5 rounded-md text-[10px] font-semibold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer transition';
      });
      renderDisasterViews();
    });
  });

  // Filter Sumber Peringatan
  document.querySelectorAll('.dsource-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.disasterSourceFilter = btn.dataset.dsource;
      document.querySelectorAll('.dsource-chip').forEach((b) => {
        const active = b.dataset.dsource === state.disasterSourceFilter;
        b.setAttribute('aria-pressed', String(active));
        b.className = active
          ? 'dsource-chip py-1 px-1.5 rounded-md text-[10px] font-semibold bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm cursor-pointer transition'
          : 'dsource-chip py-1 px-1.5 rounded-md text-[10px] font-semibold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer transition';
      });
      renderDisasterViews();
    });
  });

  // Filter Tingkat Keparahan Peringatan
  document.querySelectorAll('.dfilter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.disasterFilter = btn.dataset.dfilter;
      document.querySelectorAll('.dfilter-chip').forEach((b) => {
        const val = b.dataset.dfilter;
        const active = val === state.disasterFilter;
        b.setAttribute('aria-pressed', String(active));
        if (active) {
          if (val === 'Awas') b.className = 'dfilter-chip px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-red-600 bg-red-600 text-white shadow-sm cursor-pointer transition';
          else if (val === 'Siaga') b.className = 'dfilter-chip px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-orange-500 bg-orange-500 text-white shadow-sm cursor-pointer transition';
          else if (val === 'Waspada') b.className = 'dfilter-chip px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-amber-500 bg-amber-500 text-slate-950 shadow-sm cursor-pointer transition';
          else b.className = 'dfilter-chip px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-transparent bg-slate-900 text-white dark:bg-teal-500 dark:text-slate-950 shadow-sm cursor-pointer transition';
        } else {
          if (val === 'Awas') b.className = 'dfilter-chip px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-rose-200/80 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/60 cursor-pointer transition';
          else if (val === 'Siaga') b.className = 'dfilter-chip px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-orange-200/80 dark:border-orange-800/60 bg-orange-50 dark:bg-orange-950/50 text-orange-800 dark:text-orange-300 hover:bg-orange-100 dark:hover:bg-orange-900/60 cursor-pointer transition';
          else if (val === 'Waspada') b.className = 'dfilter-chip px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-amber-200/80 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 cursor-pointer transition';
          else b.className = 'dfilter-chip px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer transition';
        }
      });
      renderDisasterViews();
    });
  });

  // Tombol Sync Manual (termasuk Satelit & Radar bila sedang aktif)
  document.getElementById('btnSyncAll').addEventListener('click', async () => {
    const icon = document.getElementById('syncIcon');
    icon.classList.add('animate-spin');
    await Promise.all([
      fetchLiveWeatherAllCities(false),
      fetchLiveDisastersPapua(true),
      typeof refreshPapuaRadar === 'function' ? refreshPapuaRadar(true) : Promise.resolve()
    ]);
    icon.classList.remove('animate-spin');
  });

  document.getElementById('btnSyncDisasters').addEventListener('click', () => {
    fetchLiveDisastersPapua(false);
  });

  // Popover Auto-Sync & Pengaturan
  document.getElementById('btnAutoSyncMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('layerPopover').classList.add('hidden');
    document.getElementById('btnLayers')?.setAttribute('aria-expanded', 'false');
    const pop = document.getElementById('autoSyncPopover');
    const isNowOpen = !pop.classList.toggle('hidden');
    document.getElementById('btnAutoSyncMenu')?.setAttribute('aria-expanded', String(isNowOpen));
  });

  document.getElementById('btnCloseAutoSyncPopover').addEventListener('click', () => {
    document.getElementById('autoSyncPopover').classList.add('hidden');
    document.getElementById('btnAutoSyncMenu')?.setAttribute('aria-expanded', 'false');
  });

  document.getElementById('toggleAutoSyncEnabled').addEventListener('change', (e) => {
    state.autoSync.enabled = e.target.checked;
    if (state.autoSync.enabled) {
      state.autoSync.nextDisasterSyncMs = Date.now() + state.autoSync.disasterIntervalMin * 60000;
      state.autoSync.nextWeatherSyncMs = Date.now() + state.autoSync.weatherIntervalMin * 60000;
    }
    updateAutoSyncUI();
  });

  document.getElementById('selectDisasterInterval').addEventListener('change', (e) => {
    state.autoSync.disasterIntervalMin = Number(e.target.value);
    state.autoSync.nextDisasterSyncMs = Date.now() + state.autoSync.disasterIntervalMin * 60000;
    updateAutoSyncUI();
  });

  document.getElementById('selectWeatherInterval').addEventListener('change', (e) => {
    state.autoSync.weatherIntervalMin = Number(e.target.value);
    state.autoSync.nextWeatherSyncMs = Date.now() + state.autoSync.weatherIntervalMin * 60000;
    updateAutoSyncUI();
  });

  const handleToggleSound = () => {
    state.autoSync.soundEnabled = !state.autoSync.soundEnabled;
    updateSoundControlsUI();
    if (state.autoSync.soundEnabled) {
      playGentleAlertChime();
      showToast('Suara peringatan lembut diaktifkan.', 'info');
    } else {
      showToast('Suara peringatan dibisukan (Mute).', 'info');
    }
  };

  document.getElementById('btnQuickSoundToggle').addEventListener('click', handleToggleSound);
  document.getElementById('btnPopoverSoundToggle').addEventListener('click', handleToggleSound);
  document.getElementById('btnTestSound').addEventListener('click', () => {
    playGentleAlertChime();
    showToast('Memutar contoh nada peringatan lembut.', 'info');
  });

  document.getElementById('btnToggleDesktopNotif').addEventListener('click', async () => {
    if (!('Notification' in window)) return;
    if (state.autoSync.desktopNotifEnabled) {
      state.autoSync.desktopNotifEnabled = false;
      updateDesktopNotifUI();
      showToast('Notifikasi Desktop dinonaktifkan.', 'info');
      return;
    }
    if (Notification.permission === 'granted') {
      state.autoSync.desktopNotifEnabled = true;
      updateDesktopNotifUI();
      showToast('Notifikasi Desktop diaktifkan.', 'success');
    } else {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        state.autoSync.desktopNotifEnabled = true;
        showToast('Izin diberikan — Notifikasi Desktop aktif.', 'success');
      } else {
        state.autoSync.desktopNotifEnabled = false;
        showToast('Izin Notifikasi Desktop ditolak oleh browser.', 'warning');
      }
      updateDesktopNotifUI();
    }
  });

  // Dashboard Drawer
  const setDashboardVisibility = (open) => {
    state.dashboardOpen = open;
    const drawer = document.getElementById('dashboardDrawer');
    if (open) {
      drawer.classList.remove('drawer-exit', 'translate-y-[120%]');
      drawer.classList.add('drawer-enter');
      renderCharts();
    } else {
      drawer.classList.remove('drawer-enter');
      drawer.classList.add('drawer-exit', 'translate-y-[120%]');
    }
    document.getElementById('btnToggleDashboard')?.setAttribute('aria-expanded', String(open));
  };

  document.getElementById('btnToggleDashboard').addEventListener('click', () => {
    setDashboardVisibility(!state.dashboardOpen);
  });
  document.getElementById('btnCloseDashboard').addEventListener('click', () => {
    setDashboardVisibility(false);
  });

  // Keyboard Escape: tutup popover/drawer aktif secara berurutan
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const layerPop = document.getElementById('layerPopover');
    const syncPop = document.getElementById('autoSyncPopover');

    if (layerPop && !layerPop.classList.contains('hidden')) {
      layerPop.classList.add('hidden');
      document.getElementById('btnLayers')?.setAttribute('aria-expanded', 'false');
      return;
    }
    if (syncPop && !syncPop.classList.contains('hidden')) {
      syncPop.classList.add('hidden');
      document.getElementById('btnAutoSyncMenu')?.setAttribute('aria-expanded', 'false');
      return;
    }
    if (state.dashboardOpen) {
      setDashboardVisibility(false);
      return;
    }
    if (state.inspectorOpen) {
      closeInspectorDrawer();
    }
  });

  window.addEventListener('resize', () => {
    syncFloatingLayoutPositions();
  });
}

// =========================================================================
// 8. BOOTSTRAP APLIKASI
// =========================================================================
document.addEventListener('DOMContentLoaded', () => {
  initMap();
  if (typeof initPapuaRadar === 'function') {
    initPapuaRadar();
  }
  bindEvents();
  updateSoundControlsUI();
  updateDesktopNotifUI();
  renderAllWeatherViews();
  renderDisasterViews();
  refreshIcons();

  if (window.innerWidth < 768) {
    toggleLeftPanel(false);
  }

  syncFloatingLayoutPositions();
  const mainHeaderEl = document.getElementById('mainHeader');
  if (typeof ResizeObserver !== 'undefined' && mainHeaderEl) {
    new ResizeObserver(() => syncFloatingLayoutPositions()).observe(mainHeaderEl);
  }

  loadPapuaBoundaries();
  fetchLiveWeatherAllCities(true);
  fetchLiveDisastersPapua(true);
  startAutoSyncEngine();
});
