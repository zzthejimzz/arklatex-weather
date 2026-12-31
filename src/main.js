import 'leaflet/dist/leaflet.css';
import './broadcast.css';
import L from 'leaflet';
import { createBroadcastMap, addStateBorders } from './map/basemap.js';
import { createRadarLoop } from './map/radar-loop.js';
import { createVelocityLayer } from './map/velocity-layer.js';
import { createOutlookLayer } from './map/outlook-layer.js';
import { createAlertsLayer } from './map/alerts-layer.js';
import { createReportsLayer } from './map/reports-layer.js';
import { createPrecipFocusLayer } from './map/precip-focus.js';
import { createMcdLayer } from './map/mcd-layer.js';
import { createTempsLayer, dewColor } from './map/temps-layer.js';
import { createWindLayer } from './map/wind-layer.js';
import { createSatelliteLayer } from './map/satellite-layer.js';
import { createRainfallLayer } from './map/rainfall-layer.js';
import { createDroughtLayer } from './map/drought-layer.js';
import { createDroughtSource } from './data/drought.js';
import { createEroLayer } from './map/ero-layer.js';
import { createEroSource } from './data/ero.js';
import { createFireWxLayer } from './map/firewx-layer.js';
import { createFireWxSource } from './data/firewx.js';
import { createTropicalLayer, GULF_BBOX } from './map/tropical-layer.js';
import { createTropicalSource } from './data/tropical.js';
import { createTropicalStormLayer } from './map/tropical-storm-layer.js';
import { createTropicalStormSource } from './data/tropical-storm.js';
import { createBuoycamSource } from './data/buoycam.js';
import { createBuoycamCard } from './ui/buoycam-card.js';
import { createRiverGaugeLayer } from './map/river-gauge-layer.js';
import { createRiverGaugeSource } from './data/river-gauges.js';
import { createRiverWatch } from './data/river-watch.js';
import { createCpcLayer } from './map/cpc-layer.js';
import { createCpcSource } from './data/cpc.js';
import { createAlmanacSource } from './data/almanac.js';
import { createFrostSource } from './data/frost.js';
import { createUvSource } from './data/uv.js';
import { createAqiSource } from './data/aqi.js';
import { createPollenSource } from './data/pollen.js';
import { createPollenLayer } from './map/pollen-layer.js';
import { createAuroraSource } from './data/aurora.js';
import { createLunarEclipseSource } from './data/lunar-eclipse.js';
import { createWarningsYtdSource } from './data/warnings-ytd.js';
import { createWarningsYtdLayer } from './map/warnings-ytd-layer.js';
import { addCityLabels } from './map/cities.js';
import { createBanner } from './ui/banner.js';
import { createPopup } from './ui/warning-popup.js';
import { createTicker } from './ui/ticker.js';
import { createInstabilitySource } from './data/instability.js';
import { createInstabilityLayer } from './map/instability-layer.js';
import { createTempGrid } from './data/temp-grid.js';
import { createTempFieldLayer } from './map/temp-field-layer.js';
import { createNationalSource } from './data/national.js';
import { createNationalLayer } from './map/national-layer.js';
import { createForecastPanel } from './ui/forecast-panel.js';
import { createOutlookCard, peekThreats } from './ui/outlook-card.js';
import { createCityForecasts } from './data/forecast.js';
import { createObservationsSource } from './data/observations.js';
import { createDirector } from './director/director.js';
import { createLiveSource } from './data/alerts.js';
import { heatAlert } from './data/heat.js';
import { freezeAlert } from './data/freeze.js';
import { createReportsSource, pickTourReports } from './data/reports.js';
import { createMcdSource, createMcdReplaySource, pickTourMcds } from './data/mcd.js';
import { createReplaySource } from './data/replay.js';
import { loadPopulationGrid } from './data/population.js';
import { createPrecipScout } from './data/precip-scout.js';
import { boundsToLeaflet, geometryBounds } from './utils/geometry.js';
import { track, startWatchdog, startBeacon } from './utils/health.js';
import { createStatusChip } from './ui/status-chip.js';
import { createRadarKey } from './ui/radar-key.js';
import { startSoakMonitor } from './utils/soak.js';
import { radarCacheSize } from './map/radar-loop.js';
import {
  VISUAL_FIXTURES, createVisualAlertSource, createVisualForecasts, createVisualWarningSource,
} from './data/visual-fixtures.js';

const STAGE_W = 1920;
const STAGE_H = 1080;
// Rough ArkLaTex box, used only until `npm run build-geo` produces the real
// SHV-CWA region file. County/zone-based alerts are skipped in fallback mode.
const FALLBACK_BBOX = [-96.5, 30.5, -91.3, 35.0];

function fitStage() {
  const scale = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
  document.getElementById('stage').style.transform =
    `translate(-50%, -50%) scale(${scale})`;
}

async function loadGeo() {
  try {
    const res = await fetch('/geo/arklatex.json');
    if (res.ok) return await res.json();
  } catch { /* fall through to fallback */ }
  console.warn('[geo] /geo/arklatex.json missing — run `npm run build-geo`. Using fallback bbox.');
  const [w, s, e, n] = FALLBACK_BBOX;
  return {
    zones: {},
    hull: [[w, s], [e, s], [e, n], [w, n], [w, s]],
    bbox: FALLBACK_BBOX,
  };
}

async function boot() {
  fitStage();
  window.addEventListener('resize', fitStage);
  const params = new URLSearchParams(location.search);
  const visualTest = params.has('visual-test');
  const vpsMode = params.has('vps');
  if (visualTest) document.documentElement.dataset.visualTest = '';

  const [geo] = await Promise.all([loadGeo(), loadPopulationGrid()]);

  const map = createBroadcastMap(document.getElementById('map'), geo.bbox);
  if (import.meta.env.DEV) window.__map = map; // verification hook (stripped from builds)
  addStateBorders(map);
  addCityLabels(map);
  // MRMS precip-type mask covers the director's widest shots (wideBounds pad).
  const radar = createRadarLoop(map, {
    lowPower: vpsMode,
    maskBounds: L.latLngBounds(boundsToLeaflet(geo.bbox)).pad(1.6),
  });
  if (import.meta.env.DEV) window.__radar = radar; // verification hook
  const velocityLayer = createVelocityLayer(map);
  const mcdLayer = createMcdLayer(map);

  const outlookLayer = createOutlookLayer(map, geo);
  if (!visualTest) outlookLayer.show('day1');

  const alertsLayer = createAlertsLayer(map);
  const banner = createBanner(document.getElementById('banner'));
  const popup = createPopup(document.getElementById('popup-root'));
  const precipScout = createPrecipScout(geo, { latestMask: radar.latestMask });
  if (import.meta.env.DEV) window.__scout = precipScout; // verification hook

  // Shared surface observations: the ticker's temp strip and the director's
  // current-temps map mode read the same feed.
  const obsSource = createObservationsSource();
  if (!visualTest) obsSource.start();
  const tempsLayer = createTempsLayer(map);
  const windLayer = createWindLayer(map);

  // Quiet-day map modes: GOES satellite imagery, MRMS rainfall totals
  // (self-scanning), and the weekly U.S. Drought Monitor picture.
  const satelliteLayer = createSatelliteLayer(map, geo);
  createRadarKey(radar, { mute: satelliteLayer.falseColor });
  if (import.meta.env.DEV) window.__sat = satelliteLayer; // verification hook
  const rainfallLayer = createRainfallLayer(map, geo);
  const droughtSource = createDroughtSource(geo);
  if (!visualTest) droughtSource.start();
  const droughtLayer = createDroughtLayer(map);

  // WPC excessive rainfall outlook — only airs when a risk area touches the region.
  const eroSource = createEroSource(geo);
  if (!visualTest) eroSource.start();
  const eroLayer = createEroLayer(map);

  // SPC fire weather outlook — only airs when an Elevated+ area touches the region.
  const firewxSource = createFireWxSource(geo);
  if (!visualTest) firewxSource.start();
  const firewxLayer = createFireWxLayer(map);

  // NHC tropical outlook — only airs when the Atlantic has a development area.
  // onChange fires when a new/changed development area appears — rebuild the
  // idle rotation promptly instead of waiting for the current lap to wrap.
  // (director is defined below; the callback only runs on a later poll.)
  const tropicalSource = createTropicalSource(() => director.refreshIdlePlan());
  if (!visualTest) tropicalSource.start();
  const tropicalLayer = createTropicalLayer(map);

  // NHC active-storm tracking (forecast track + cone) — only airs once a
  // disturbance actually gets a number, the follow-up to the outlook above.
  // onChange fires when a system is newly named or changes classification —
  // fold it into the idle rotation within a stop rather than a full lap later.
  const tropicalStormSource = createTropicalStormSource(() => director.refreshIdlePlan());
  if (!visualTest) tropicalStormSource.start();
  const tropicalStormLayer = createTropicalStormLayer(map);

  // NOAA buoy cameras near an active storm — the "what it looks like out
  // there" follow-up to the track and satellite shots. Daylight only.
  const buoycamSource = createBuoycamSource(() => director.refreshIdlePlan());
  if (!visualTest) buoycamSource.start();
  const buoycamCard = createBuoycamCard(map);

  // NWS river gauges: the list feed (flood status for the ticker and map pins)
  // and River Watch (the main rivers' history + forecast).
  const riverSource = createRiverGaugeSource(geo);
  const riverWatch = createRiverWatch(riverSource);
  if (!visualTest) { riverSource.start(); riverWatch.start(); }
  const riverLayer = createRiverGaugeLayer(map);

  // CPC 6–10 & 8–14 day temperature/precip outlooks — only airs for a product
  // the region actually leans above/below normal on (the beyond-the-week read).
  const cpcSource = createCpcSource(geo);
  if (!visualTest) cpcSource.start();
  const cpcLayer = createCpcLayer(map);

  // Storm fuel (CAPE + deep-layer shear) grid for the severe-ingredients map —
  // the director only airs it on SPC Marginal+ days.
  const instabilitySource = createInstabilitySource(geo);
  if (!visualTest) instabilitySource.start();
  const instabilityLayer = createInstabilityLayer(map);

  // Quiet-day looks: the color temperature map (now + a 24-hour loop, off the
  // same model grid), and a national radar pull-back.
  const tempGrid = createTempGrid(instabilitySource, obsSource);
  const tempField = createTempFieldLayer(map);
  const nationalSource = createNationalSource({ latestMask: radar.warmWide });
  const nationalLayer = createNationalLayer(map, L.latLngBounds(boundsToLeaflet(geo.bbox)).getCenter());

  // Daily climate almanac: normals + records for the climate cities.
  const almanacSource = createAlmanacSource();
  if (!visualTest) almanacSource.start();

  // Frost/freeze & growing-season normals for the climate cities — static
  // data, fetched once.
  const frostSource = createFrostSource();
  if (!visualTest) frostSource.start();

  // UV Index (EPA daily forecast) and air quality (Open-Meteo US AQI) for
  // the climate cities — both keyless, refreshed feeds like the ticker temps.
  const uvSource = createUvSource();
  if (!visualTest) uvSource.start();
  const aqiSource = createAqiSource();
  if (!visualTest) aqiSource.start();

  // Pollen index (Pollen.com/IQVIA) for the climate cities — map dots +
  // one-city detail card in the same director stop.
  const pollenSource = createPollenSource();
  if (!visualTest) pollenSource.start();
  const pollenLayer = createPollenLayer(map);

  // Aurora / geomagnetic-storm outlook — NOAA SWPC Kp index + G-scale.
  // National product like the tropical outlook: no locality gate, just an
  // always-available quiet-day filler.
  const auroraSource = createAuroraSource();
  if (!visualTest) auroraSource.start();

  // Lunar eclipse — a datebook of known events plus a live local
  // cloud-cover read; only ever produces data on the handful of nights a
  // year an eclipse is actually happening.
  const eclipseSource = createLunarEclipseSource();
  if (!visualTest) eclipseSource.start();

  // Year-to-date warnings & watches — a quiet-day summary card, from the IEM
  // VTEC archive (static-ish yearly tally, fetched a few times a day).
  // Dev: ?ytd=2027-01-20 shifts the card's clock to preview a given date
  // (e.g. the new-year recap); a bare ?ytd keeps the real date.
  const ytdSkew = /^\d{4}-\d{2}-\d{2}$/.test(params.get('ytd') ?? '')
    ? Date.parse(`${params.get('ytd')}T12:00:00`) - Date.now() : 0;
  const warningsYtdSource = createWarningsYtdSource({
    zones: geo.zones,
    now: () => new Date(Date.now() + ytdSkew),
  });
  const warningsYtdLayer = createWarningsYtdLayer(map, geo.zones);
  if (!visualTest) warningsYtdSource.start();

  const forecasts = visualTest ? createVisualForecasts() : createCityForecasts();
  forecasts.start();
  const forecastPanel = createForecastPanel({
    root: document.getElementById('forecast-root'), map, forecasts,
  });

  const replayName = params.get('replay');
  const source = visualTest && replayName === 'visual-warning'
    ? createVisualWarningSource(geo)
    : replayName
      ? createReplaySource(geo, replayName, { loop: params.has('loop') })
      : visualTest ? createVisualAlertSource() : createLiveSource(geo);

  // Local Storm Reports (ground truth pins + director tour stops). Live only —
  // current real-world reports would be incongruent over a replayed outbreak.
  const reportsLayer = createReportsLayer(map);
  const precipFocusLayer = createPrecipFocusLayer(map);
  let latestReports = [];
  if (!replayName && !visualTest) {
    createReportsSource(geo).start(({ reports, added }) => {
      reportsLayer.update(reports, added);
      latestReports = reports;
    });
  }
  // get() = curated idle-tour picks (computed on demand — the recency window
  // keeps sliding); all() = everything on the map, for in-warning matching.
  const reportsFeed = {
    get: () => pickTourReports(latestReports),
    all: () => latestReports,
  };

  // Mesoscale Discussions — outline on the map + director idle-tour stops. Runs
  // in both modes: live from IEM, or from the replay file's `mcds` array (so
  // the tour can be exercised when there's no live MCD over the region).
  let latestMcds = [];
  const mcdSource = replayName ? createMcdReplaySource(geo, replayName) : createMcdSource(geo);
  if (!visualTest) {
    mcdSource.start(({ mcds }) => {
      mcdLayer.update(mcds);
      latestMcds = mcds;
    });
  }
  const mcdFeed = {
    get: () => pickTourMcds(latestMcds),
    all: () => latestMcds,
  };

  // The ticker reads the feeds above — no fetches of its own.
  const ticker = createTicker(document.getElementById('ticker'), {
    geo,
    feeds: {
      obs: obsSource, forecasts, almanac: almanacSource, mcds: mcdFeed, rivers: riverSource,
      aqi: aqiSource, uv: uvSource, pollen: pollenSource, aurora: auroraSource,
    },
  }, { live: !visualTest });

  const regionBounds = L.latLngBounds(boundsToLeaflet(geo.bbox)).pad(0.04);
  const director = createDirector({
    map, alertsLayer, outlookLayer, popup, forecastPanel, regionBounds, precipScout,
    radar, reportsLayer, precipFocusLayer, reportsFeed, mcdLayer, mcdFeed, tempsLayer, windLayer, obsFeed: obsSource,
    velocityLayer, satelliteLayer, rainfallLayer, droughtLayer, droughtFeed: droughtSource,
    eroLayer, eroFeed: eroSource,
    firewxLayer, firewxFeed: firewxSource, tropicalLayer, tropicalFeed: tropicalSource,
    tropicalStormLayer, tropicalStormFeed: tropicalStormSource,
    buoycamCard, buoycamFeed: buoycamSource,
    riverLayer, riverFeed: riverSource, riverWatch,
    cpcLayer, cpcFeed: cpcSource,
    almanacFeed: almanacSource, frostFeed: frostSource,
    uvFeed: uvSource, aqiFeed: aqiSource,
    pollenLayer, pollenFeed: pollenSource, auroraFeed: auroraSource,
    eclipseFeed: eclipseSource, warningsYtdFeed: warningsYtdSource, warningsYtdLayer,
    instabilityLayer, instabilityFeed: instabilitySource,
    tempField, tempGrid, nationalLayer, nationalFeed: nationalSource,
  });

  // The chip renders itself from the health registry on its own clock — a
  // dead poll loop can't freeze it at a reassuring old timestamp.
  createStatusChip(document.getElementById('mode-chip'), source.mode);

  // Alert freshness feeds the chip and (critical) the watchdog reload. Wired
  // through onStatus so live and replay sources are covered identically.
  const alertsBeat = track('alerts', { pollMs: 30_000, critical: true });

  source.start(
    update => {
      alertsLayer.update(update.alerts);
      banner.setAlerts(update.alerts);
      ticker.setAlerts(update.alerts);
      director.onAlerts(update);
    },
    status => (status.ok ? alertsBeat.ok() : alertsBeat.attempt()),
  );

  if (!visualTest) startWatchdog();
  if (!visualTest && import.meta.env.PROD) startBeacon();
  if (params.has('soak')) {
    startSoakMonitor({ map, extras: { imgCache: radarCacheSize } });
  }

  // Dev-only: ?cam=lat,lon,zoom parks the camera and skips the director —
  // for checking framing / label collision at arbitrary zooms. ?panel forces
  // the forecast panel open as soon as its data arrives.
  const cam = params.get('cam');
  if (cam) {
    const [lat, lon, z] = cam.split(',').map(Number);
    map.setView([lat, lon], z);
  } else if (params.has('stop')) {
    // Dev-only: ?stop=overview / temp-loop / national / … holds one idle stop
    // on air. Waits for a quiet map, as the rotation would.
    director.air(params.get('stop'));
  } else if (params.has('lsr')) {
    // Dev-only: park on the newest storm report with its card + highlighted
    // pin — checks the report visuals without waiting out the director.
    const t = setInterval(() => {
      const r = latestReports[0];
      if (!r) return;
      clearInterval(t);
      map.setView([r.lat, r.lon], 10.5);
      reportsLayer.highlight(r.id);
      popup.showReport(r);
    }, 500);
  } else if (params.has('mcd')) {
    // Dev-only: park on the newest MCD with its outline highlighted + card —
    // checks the MCD visuals without waiting out the director.
    const t = setInterval(() => {
      const m = latestMcds[0];
      if (!m || !m.bounds) return;
      clearInterval(t);
      map.fitBounds(boundsToLeaflet(m.bounds), { padding: [80, 80], maxZoom: 8.2 });
      mcdLayer.highlight(m.key);
      popup.showMcd(m);
    }, 500);
  } else if (params.has('vel')) {
    // Dev-only: park near the warning-sized default view with the velocity
    // overlay up — checks the velocity loop + reflectivity handoff without a
    // live warning. ?vel=lat,lon picks the nearest radar to that point.
    const [vlat, vlon] = (params.get('vel') || '32.45,-93.84').split(',').map(Number);
    map.setView([vlat, vlon], 9.5);
    velocityLayer.show(vlat, vlon, () => radar.setHidden(true));
  } else if (params.has('temps')) {
    // Dev-only: park wide with the current-temps chips as soon as obs arrive.
    map.fitBounds(regionBounds);
    const t = setInterval(() => {
      const obs = obsSource.get();
      if (obs.length < 5) return;
      clearInterval(t);
      tempsLayer.show(obs);
    }, 500);
  } else if (params.has('feels')) {
    // Dev-only: park wide with feels-like chips as soon as obs arrive.
    map.fitBounds(regionBounds);
    const t = setInterval(() => {
      const obs = obsSource.get().filter(o => o.feelsF != null);
      if (obs.length < 5) return;
      clearInterval(t);
      tempsLayer.show(obs, 'feelsF');
    }, 500);
  } else if (params.has('wind')) {
    // Dev-only: park wide with the wind & gusts chips as soon as obs arrive.
    map.fitBounds(regionBounds);
    const t = setInterval(() => {
      const obs = obsSource.get().filter(o => o.windMph != null);
      if (obs.length < 5) return;
      clearInterval(t);
      windLayer.show(obs);
    }, 500);
  } else if (params.has('dew')) {
    // Dev-only: park wide with the dew-point / muggy-meter chips once obs arrive.
    map.fitBounds(regionBounds);
    const t = setInterval(() => {
      const obs = obsSource.get().filter(o => o.dewF != null);
      if (obs.length < 5) return;
      clearInterval(t);
      tempsLayer.show(obs, 'dewF', dewColor);
    }, 500);
  } else if (params.has('rain')) {
    // Dev-only: park wide with rainfall totals over a hidden radar loop.
    // ?rain picks 24h; ?rain=p48h / ?rain=p72h select the other windows.
    map.fitBounds(regionBounds);
    rainfallLayer.show(params.get('rain') || 'p24h', () => radar.setHidden(true));
  } else if (params.has('sat')) {
    // Dev-only: park wide with a GOES channel up over the animating radar.
    // ?sat picks the infrared loop; ?sat=geocolor / wv / vis / ir select the
    // others (vis/ir are the IEM fallback stills; visible is black at night).
    map.fitBounds(regionBounds);
    outlookLayer.hide();
    satelliteLayer.show(params.get('sat') || 'irloop');
  } else if (params.has('fuel')) {
    // Dev-only: park wide on the storm-fuel (CAPE + shear) map, ungated by
    // SPC. ?fuel picks Day 1's peak hour; ?fuel=2 selects Day 2's.
    const day = Number(params.get('fuel')) === 2 ? 2 : 1;
    map.fitBounds(regionBounds);
    const t = setInterval(() => {
      const f = instabilitySource.frame(day);
      if (!f) return;
      clearInterval(t);
      outlookLayer.hide();
      radar.setHidden(true);
      instabilityLayer.show(f);
      console.log(`[fuel] day ${day} ${f.label}: peak ${f.peak.cape} J/kg, shear ${f.maxShear} kt`);
    }, 500);
  } else if (params.has('drought')) {
    // Dev-only: park wide with the drought monitor fills once they arrive.
    map.fitBounds(regionBounds);
    outlookLayer.hide();
    const t = setInterval(() => {
      const features = droughtSource.get();
      if (!features.length) return;
      clearInterval(t);
      droughtLayer.show(features);
    }, 500);
  } else if (params.has('ero')) {
    // Dev-only: park wide with the excessive rainfall fills once they arrive.
    // ?ero picks day 1; ?ero=day2 selects day 2.
    const day = params.get('ero') || 'day1';
    map.fitBounds(regionBounds);
    const t = setInterval(() => {
      const features = eroSource.get(day);
      if (!features.length) return;
      clearInterval(t);
      outlookLayer.hide(); // here, not at boot — the async day-1 show would repaint over an early hide
      eroLayer.show(features);
    }, 500);
  } else if (params.has('cpc')) {
    // Dev-only: park wide with a CPC outlook's fills once they arrive. ?cpc
    // picks 6–10 day temperature; ?cpc=610prcp / 814temp / 814prcp select the
    // other three products.
    const product = params.get('cpc') || '610temp';
    map.fitBounds(regionBounds);
    const t = setInterval(() => {
      const features = cpcSource.get(product);
      if (!features.length) return;
      clearInterval(t);
      outlookLayer.hide(); // after data, like ?ero — the async day-1 show would repaint over an early hide
      cpcLayer.show(product, features);
    }, 500);
  } else if (params.has('river')) {
    // Dev-only: hold the River Watch page. ?river takes the first river in;
    // ?river=LID waits for that gauge (up to ~6 min for the last ones).
    const lid = params.get('river');
    const t = setInterval(() => {
      const r = lid ? riverWatch.all().find(v => v.lid === lid && v.obs.length) : riverWatch.next();
      if (!r || !map.setRiversLit) return;
      clearInterval(t);
      forecastPanel.showRiver(r);
      map.setRiversLit(true);
      riverLayer.show(riverWatch.all(), r.lid, riverSource.get());
      map.fitBounds(regionBounds);
    }, 500);
  } else if (params.has('outlook')) {
    // Dev-only: park on a categorical convective outlook shot with its card
    // (risk or quiet, as the director would air it). ?outlook picks day 1;
    // ?outlook=day2 / day3 select the others.
    const day = params.get('outlook') || 'day1';
    const card = createOutlookCard();
    map.fitBounds(regionBounds.pad(0.7));
    radar.setHidden(true);
    outlookLayer.show(day, { emphasize: true }).then(async info => {
      if (!info) return;
      if (info.worst?.order >= 1) card.showRisk(day, info, await peekThreats(outlookLayer, day));
      else card.showQuiet([{ n: day.slice(3), info }]);
    });
  } else if (params.has('fire')) {
    // Dev-only: park with the fire weather fills once they arrive, framed to
    // the areas themselves (the live product is often far from the region on
    // a random day). ?fire picks day 1; ?fire=day2 selects day 2.
    const day = params.get('fire') || 'day1';
    const t = setInterval(() => {
      const features = firewxSource.get(day);
      if (!features.length) return;
      clearInterval(t);
      outlookLayer.hide(); // here, not at boot — the async day-1 show would repaint over an early hide
      firewxLayer.show(features);
      const b = features.map(f => geometryBounds(f.geometry)).filter(Boolean);
      if (b.length) {
        const union = [
          Math.min(...b.map(x => x[0])), Math.min(...b.map(x => x[1])),
          Math.max(...b.map(x => x[2])), Math.max(...b.map(x => x[3])),
        ];
        map.fitBounds(boundsToLeaflet(union), { padding: [60, 60] });
      } else {
        map.fitBounds(regionBounds);
      }
    }, 500);
  } else if (params.has('tropical')) {
    // Dev-only: park on the Gulf-wide tropical outlook shot. ?tropical uses
    // live data (blank until the Atlantic wakes up); ?tropical=mock paints
    // two fabricated disturbances so the visuals stay checkable off-season.
    // Add &tropfocus=N to park on the per-disturbance focus shot instead
    // (N indexes the areas ascending by chance, like the director does).
    const mock = {
      areas: [{
        type: 'Feature',
        properties: { basin: 'Atlantic', prob2day: '10%', prob7day: '30%', risk7day: 'Low' },
        geometry: { type: 'Polygon', coordinates: [[[-82, 14.5], [-77.5, 13.5], [-74, 15], [-74.5, 18.5], [-78.5, 19.5], [-81.5, 17.5], [-82, 14.5]]] },
      }, {
        type: 'Feature',
        properties: { basin: 'Atlantic', prob2day: '20%', prob7day: '60%', risk7day: 'Medium' },
        geometry: { type: 'Polygon', coordinates: [[[-95, 22], [-90, 20], [-86, 21.5], [-85.5, 25], [-89, 26.5], [-93.5, 25.5], [-95, 22]]] },
      }],
      points: [{
        type: 'Feature',
        properties: { basin: 'Atlantic', prob2day: '10%', prob7day: '30%', risk7day: 'Low' },
        geometry: { type: 'Point', coordinates: [-76.5, 15.5] },
      }, {
        type: 'Feature',
        properties: { basin: 'Atlantic', prob2day: '20%', prob7day: '60%', risk7day: 'Medium' },
        geometry: { type: 'Point', coordinates: [-88.5, 21] },
      }],
    };
    const useMock = params.get('tropical') === 'mock';
    const focusIdx = params.has('tropfocus') ? Number(params.get('tropfocus')) || 0 : null;
    map.fitBounds(regionBounds); // hold the region until data shows up
    const t = setInterval(() => {
      const data = useMock ? mock : tropicalSource.get();
      if (!data.areas.length) return;
      clearInterval(t);
      outlookLayer.hide(); // after data, like ?fire — the async day-1 show would repaint over an early hide
      const info = tropicalLayer.show(data, focusIdx);
      if (info?.focus) {
        map.fitBounds(L.latLngBounds(boundsToLeaflet(info.focus.bbox)).pad(0.35), { maxZoom: 7 });
        return;
      }
      const b = L.latLngBounds(boundsToLeaflet(GULF_BBOX)).extend(regionBounds);
      if (info?.bbox) b.extend(L.latLngBounds(boundsToLeaflet(info.bbox)));
      map.fitBounds(b.pad(0.05));
    }, 500);
  } else if (params.has('tropstorm')) {
    // Dev-only: park on the NHC active-storm tracking shot. ?tropstorm uses
    // live data (blank until the NHC is advising on an Atlantic system);
    // ?tropstorm=mock paints a fabricated Gulf-bound depression so the track/
    // cone visuals stay checkable off-season.
    const mockPoint = (tau, lon, lat, stormtype, maxwind, datelbl) => ({
      type: 'Feature',
      properties: {
        stormname: 'Tropical Storm Example', stormtype, tcdvlp: 'Tropical Storm',
        maxwind, gust: maxwind + 10, mslp: 1000, ssnum: 0, tau, datelbl,
        tcdir: 320, tcspd: 8, advdate: '400 PM CDT Sat Jul 18 2026', advisnum: '3',
      },
      geometry: { type: 'Point', coordinates: [lon, lat] },
    });
    const mock = {
      points: [
        mockPoint(0, -88.5, 21.0, 'TS', 45, '4:00 PM Sat'),
        mockPoint(24, -89.5, 23.5, 'TS', 55, '4:00 PM Sun'),
        mockPoint(48, -90.2, 26.5, 'HU', 70, '4:00 PM Mon'),
        mockPoint(72, -90.8, 29.3, 'HU', 85, '4:00 PM Tue'),
      ],
      track: {
        type: 'Feature', properties: { stormname: 'Example' },
        geometry: { type: 'LineString', coordinates: [[-88.5, 21.0], [-89.5, 23.5], [-90.2, 26.5], [-90.8, 29.3]] },
      },
      cone: {
        type: 'Feature', properties: { stormname: 'Example' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[-90, 20.3], [-87.5, 21], [-88, 23.5], [-88.7, 26.5], [-89.2, 29.5],
            [-92.4, 29.1], [-91.8, 26.5], [-91, 23.5], [-90, 20.3]]],
        },
      },
    };
    const useMock = params.get('tropstorm') === 'mock';
    map.fitBounds(regionBounds); // hold the region until data shows up
    const t = setInterval(() => {
      const storms = useMock ? [mock] : tropicalStormSource.get();
      if (!storms.length) return;
      clearInterval(t);
      outlookLayer.hide();
      const info = tropicalStormLayer.show(storms[0]);
      const b = L.latLngBounds(boundsToLeaflet(GULF_BBOX)).extend(regionBounds);
      if (info?.bbox) b.extend(L.latLngBounds(boundsToLeaflet(info.bbox)));
      map.fitBounds(b.pad(0.05));
    }, 500);
  } else if (params.has('buoycam')) {
    // Dev-only: park on the buoy-camera shot for the first active storm's
    // nearest daylit buoy (?buoycam=N picks the Nth nearest). Live data only —
    // blank without an NHC storm, or after dark.
    map.fitBounds(regionBounds);
    const n = Number(params.get('buoycam')) || 0;
    const t = setInterval(() => {
      const storm = tropicalStormSource.get()[0];
      const buoy = buoycamSource.near(storm)[n];
      if (!buoy) return;
      clearInterval(t);
      outlookLayer.hide();
      radar.setHidden(true);
      satelliteLayer.show('geocolor');
      const name = storm.points[0].properties.stormname?.split(' ').at(-1);
      buoycamCard.show(buoy, { stormName: name, photoPromise: buoycamSource.photo(buoy), obsPromise: buoycamSource.observations(buoy.id) });
      const [lon, lat] = storm.points[0].geometry.coordinates;
      const b = L.latLngBounds([[buoy.lat, buoy.lon], [lat, lon]]);
      const c = b.getCenter();
      b.extend([c.lat + 2.5, c.lng + 2.5]).extend([c.lat - 2.5, c.lng - 2.5]);
      map.fitBounds(b.pad(0.1), { paddingBottomRight: [800, 0] });
    }, 500);
  } else if (visualTest && replayName) {
    director.boot();
  } else if (visualTest) {
    map.fitBounds(regionBounds);
    radar.setHidden(true);
    outlookLayer.hide();
    document.documentElement.dataset.visualReady = 'overview';
  } else {
    director.boot();
  }
  if (params.has('panel')) {
    // ?panel forces the regional 3-day outlook; ?panel=city forces the
    // 7-day spotlight.
    const city = params.get('panel') === 'city';
    if (visualTest) {
      city ? forecastPanel.showCity(0) : forecastPanel.show({ spc: VISUAL_FIXTURES.forecastSpc });
      document.documentElement.dataset.visualReady = 'forecast';
    } else {
      // The outlook tags days with their SPC risk — peek the categoricals first.
      const spc = city ? Promise.resolve({}) : Promise.all(['day1', 'day2', 'day3'].map(d => outlookLayer.peek(d, 'cat')))
        .then(([day1, day2, day3]) => ({ day1, day2, day3 }));
      spc.then(s => {
        const t = setInterval(() => {
          if (city ? forecastPanel.showCity(0) : forecastPanel.show({ spc: s })) clearInterval(t);
        }, 500);
      });
    }
  }
  if (params.has('almanac')) {
    // ?almanac forces the almanac page once its data arrives; ?almanac=N
    // picks a city by index.
    const idx = Number(params.get('almanac')) || 0;
    if (visualTest) {
      forecastPanel.showAlmanac(VISUAL_FIXTURES.almanac, { nowF: 98, dateLabel: 'July 19' });
      document.documentElement.dataset.visualReady = 'almanac';
    } else {
      const t = setInterval(() => {
        const c = almanacSource.get()[idx];
        const obs = obsSource.get();
        if (!c || !obs.length) return; // wait for both feeds so the Now hero shows
        const nowF = obs.find(o => o.id === c.obsId)?.tempF ?? null;
        if (forecastPanel.showAlmanac(c, { nowF, dateLabel: almanacSource.dateLabel() })) clearInterval(t);
      }, 500);
    }
  }
  if (params.has('frost')) {
    // ?frost forces the frost/freeze page once its data arrives; ?frost=N
    // picks a city by index.
    const idx = Number(params.get('frost')) || 0;
    const t = setInterval(() => {
      const c = frostSource.get()[idx];
      if (!c) return;
      if (forecastPanel.showFrost(c)) clearInterval(t);
    }, 500);
  }
  if (params.has('uv')) {
    // ?uv forces the UV index page once its data arrives; ?uv=N picks a city
    // by index.
    const idx = Number(params.get('uv')) || 0;
    if (visualTest) {
      forecastPanel.showUv(VISUAL_FIXTURES.uv);
      document.documentElement.dataset.visualReady = 'uv';
    } else {
      const t = setInterval(() => {
        const c = uvSource.get()[idx];
        if (!c) return;
        if (forecastPanel.showUv(c)) clearInterval(t);
      }, 500);
    }
  }
  if (params.has('aqi')) {
    // ?aqi forces the air quality page once its data arrives; ?aqi=N picks a
    // city by index.
    const idx = Number(params.get('aqi')) || 0;
    if (visualTest) {
      forecastPanel.showAqi(VISUAL_FIXTURES.aqi);
      document.documentElement.dataset.visualReady = 'aqi';
    } else {
      const t = setInterval(() => {
        const c = aqiSource.get()[idx];
        if (!c) return;
        if (forecastPanel.showAqi(c)) clearInterval(t);
      }, 500);
    }
  }
  if (params.has('pollen')) {
    // ?pollen forces the pollen page + every city's map dot once the data
    // arrives; ?pollen=N picks the card's city by index.
    const idx = Number(params.get('pollen')) || 0;
    if (visualTest) {
      const cities = VISUAL_FIXTURES.pollen;
      forecastPanel.showPollen(cities[idx]);
      pollenLayer.show(cities);
      document.documentElement.dataset.visualReady = 'pollen';
    } else {
      const t = setInterval(() => {
        const cities = pollenSource.get();
        const c = cities[idx];
        if (!c) return;
        if (forecastPanel.showPollen(c)) {
          pollenLayer.show(cities);
          clearInterval(t);
        }
      }, 500);
    }
  }
  if (params.has('aurora')) {
    // Dev-only: ?aurora forces the aurora/Kp page once its data arrives.
    // The SWPC fetch is fast enough to occasionally beat the director's
    // first overview tick (which hides the panel) — same race ?moon dodges
    // below, so start the retry loop after the same delay.
    if (visualTest) {
      forecastPanel.showAurora(VISUAL_FIXTURES.aurora);
      document.documentElement.dataset.visualReady = 'aurora';
    } else {
      setTimeout(() => {
        const t = setInterval(() => {
          if (forecastPanel.showAurora(auroraSource.get())) clearInterval(t);
        }, 500);
      }, 2_500);
    }
  }
  if (params.has('eclipse')) {
    // Dev-only: ?eclipse forces the lunar-eclipse page. Live data only ever
    // has something during an actual eclipse window, so this synthesizes a
    // fixture-shaped event when nothing's active, same idea as ?heat.
    if (visualTest) {
      forecastPanel.showEclipse(VISUAL_FIXTURES.eclipse);
      document.documentElement.dataset.visualReady = 'eclipse';
    } else {
      setTimeout(() => {
        const t = setInterval(() => {
          const data = eclipseSource.get() ?? VISUAL_FIXTURES.eclipse;
          if (forecastPanel.showEclipse(data)) clearInterval(t);
        }, 500);
      }, 2_500);
    }
  }
  if (params.has('ytd')) {
    // Dev-only: ?ytd forces the year-to-date warnings page once the IEM
    // archive fetch resolves (?ytd=YYYY-MM-DD previews it as of that date).
    const t = setInterval(() => {
      const data = warningsYtdSource.get();
      if (!data) return;
      if (!forecastPanel.showWarningsYtd(data)) return;
      clearInterval(t);
      warningsYtdLayer.show(data);
      radar.setHidden(true);
    }, 500);
  }
  if (params.has('heat')) {
    // Dev-only: ?heat forces the heat-safety page. A live heat alert may not be
    // in the feed, so synthesize one from the tier param to check the card:
    // ?heat (warning look, purple) / ?heat=advisory / ?heat=watch. Delayed past
    // the director's first overview tick, same as ?moon/?aurora.
    const event = params.get('heat') === 'advisory' ? 'Heat Advisory'
      : params.get('heat') === 'watch' ? 'Extreme Heat Watch'
      : 'Extreme Heat Warning';
    const heat = heatAlert([{ props: { event } }]);
    setTimeout(() => forecastPanel.showHeat(heat), 2_500);
  }
  if (params.has('freeze')) {
    // Dev-only: ?freeze forces the freeze-safety page, same idea as ?heat:
    // ?freeze (hard freeze warning) / ?freeze=warning / ?freeze=watch.
    const event = params.get('freeze') === 'warning' ? 'Freeze Warning'
      : params.get('freeze') === 'watch' ? 'Freeze Watch'
      : 'Hard Freeze Warning';
    const freeze = freezeAlert([{ props: { event } }]);
    setTimeout(() => forecastPanel.showFreeze(freeze), 2_500);
  }
  if (params.has('moon')) {
    // ?moon forces the moon-phases page — computed locally, nothing to wait
    // on, but delayed past the director's first overview tick (which hides
    // the panel); ?panel/?almanac dodge that only because they wait on data.
    if (visualTest) {
      forecastPanel.showMoon();
      document.documentElement.dataset.visualReady = 'moon';
    } else {
      setTimeout(() => forecastPanel.showMoon(), 2_500);
    }
  }
  if (params.has('sun')) {
    // ?sun forces the Sun & Daylight page — computed locally like ?moon, so
    // the same delay past the director's first overview tick applies.
    if (visualTest) {
      forecastPanel.showSun();
      document.documentElement.dataset.visualReady = 'sun';
    } else {
      setTimeout(() => forecastPanel.showSun(), 2_500);
    }
  }
}

boot();
