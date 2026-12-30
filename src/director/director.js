// The broadcast "director": decides where the camera looks. Something should
// always be happening on screen.
//
// Warnings active:  overview ↔ tour each warning by severity; a newly issued
//                   warning pre-empts whatever is on screen. A lone warning
//                   gets most of the airtime, and a high-end warning (tornado /
//                   destructive severe) gets revisited between every other stop.
// No warnings:      idle plan built fresh each cycle from whatever exists —
//                   watches (flashing outline + detail card), lower-tier alerts
//                   (flood warnings / statements / advisories, each with the
//                   detail card), radar echo clusters from the precip scout,
//                   SPC outlooks Days 1–3 (wide), current temps, wind &
//                   gusts (only when it's breezy enough to be a story), GOES
//                   satellite (IR loop/water vapor around the clock, GeoColor loop by
//                   day), rainfall totals + River Watch (one river's level
//                   and forecast; every lap while one is flooding or
//                   forecast to, otherwise now and then) + drought monitor (+ WPC
//                   excessive rainfall when a flash-flood risk area sits
//                   locally, + fire weather when SPC has an Elevated+ area
//                   locally, + any NHC-numbered system's forecast track and
//                   cone of uncertainty, + the tropical outlook when the
//                   Atlantic has a development area — with a per-disturbance
//                   camera visit when there are several), then the forecast
//                   board, the CPC 6–10 & 8–14 day temperature/precipitation
//                   outlooks (only for a product the region leans above/below
//                   normal on), the climate almanac, frost/freeze + growing-season normals,
//                   UV index, air quality, and the pollen count — index dots
//                   for every city plus one city's allergen detail card
//                   (each one city per cycle);
//                   genuinely quiet cycles close on the moon-phases page,
//                   and — rarer still, since an aurora down here is real
//                   news only during a G1+ storm — an occasional aurora /
//                   Kp-index outlook page; a lunar eclipse page airs on the
//                   handful of nights a year one's actually happening,
//                   timeline + local cloud-cover viewing chance, unthrottled.
import L from 'leaflet';
import { boundsToLeaflet, pointInGeometry, geometryBounds, bboxesOverlap } from '../utils/geometry.js';
import { GULF_BBOX } from '../map/tropical-layer.js';
import { isTourable, announces } from './scoring.js';
import { track } from '../utils/health.js';
import { formatInches, legendHtml } from '../map/rainfall-layer.js';
import { metricOf, cpcDir } from '../map/cpc-layer.js';
import { dewColor, tempColor } from '../map/temps-layer.js';
import { PRECIP_COLORS } from '../map/temp-field-layer.js';
import { capeColor } from '../map/instability-layer.js';
import { PRECIP_MIN_MM } from '../data/temp-grid.js';
import { nearestPlaceLabel } from '../map/cities.js';
import { dewLabel } from '../utils/dewpoint.js';
import { formatDate } from '../utils/time.js';
import { heatAlert } from '../data/heat.js';
import { freezeAlert } from '../data/freeze.js';
import { icon } from '../ui/icons.js';
import { createOutlookCard, peekThreats, outlookDate } from '../ui/outlook-card.js';
import { CATEGORICAL } from '../utils/map-colors.js';

const TOUR_DWELL_MS = 25_000;
const OVERVIEW_DWELL_MS = 30_000;
const SOLO_TOUR_DWELL_MS = 45_000; // lone warning holds the shot longer
const SOLO_OVERVIEW_DWELL_MS = 15_000;
const FLY_MS = 2_400;
// Reactive severe-weather shots (warning/watch tours, storm-report pins, MCD
// outlines) hard-cut instead of gliding. On the GPU-less VPS an animated zoom
// just CSS-scales the whole scene (radar, GL basemap, warning outlines) for the
// duration of the flight and only re-renders sharp on landing — so any glide,
// however short, is a blurry stretch. A jump (0 = no animation, see fly()) has
// no scaled frames at all: the scene renders sharp straight at the destination.
// Ambient idle shots keep the cinematic FLY_MS glide.
const CUT_FLY_MS = 0;
const TOUR_MAX_ZOOM = 12.4; // vector road names populate from GL z11 (Leaflet 12) — streets read on air
const VELOCITY_MAX_ZOOM = 10.5; // single-site velocity is ~0.5 km/px (native z8.5); pull out so tiles aren't 20× upscaled
const WATCH_MAX_ZOOM = 8.5;
const POI_MAX_ZOOM = 9.4;
const MINOR_MAX_ZOOM = 9.8; // flood warnings / statements cover zones — stay wide enough to frame them
const MCD_MAX_ZOOM = 8.2;   // MCDs span multiple counties — keep the whole outline framed
const REPORT_MAX_ZOOM = 11; // storm report pins: close enough to name the town
const REPORT_BOX_M = 36_000; // fly frame around a report point (~36 km square)
// Steady rivers aren't news: River Watch waits this long between showings
// (about every third lap) unless one is flooding or forecast to. Wall-clock for
// the same reason as AURORA_QUIET_MIN_GAP_MS below.
const RIVER_QUIET_MIN_GAP_MS = 45 * 60 * 1000;
// Reports inside an active warning polygon join the warning rotation —
// ground truth from inside the box beats another polygon lap. Same 3 h window
// as the map pins; shorter dwell than idle stops so warnings keep the airtime.
const REPORT_IN_WARN_WINDOW_MS = 3 * 60 * 60 * 1000;
const REPORT_IN_WARN_DWELL_MS = 15_000;
const REPORT_IN_WARN_MAX = 2;
// A real geomagnetic storm (G1+) is worth a look any cycle, but "all quiet" —
// the overwhelming majority of days — is even less of a story than the moon
// phases, so it's throttled to a minimum real-world gap between showings.
// Deliberately a wall-clock gap, not a "every Nth idle-plan rebuild" counter:
// idlePlan gets wiped and immediately rebuilt every time a brief warning
// clears (any short-lived advisory flickering on/off costs a rebuild), so a
// counter-based throttle fires far more often in wall-clock time than its
// name suggests on an active weather day — a rebuild is not a lap.
const AURORA_QUIET_MIN_GAP_MS = 45 * 60 * 1000;

// A Gulf-adjacent disturbance at High risk (NHC's own tier starts at 70%,
// this station picks up the pace at 80%) is appointment viewing — the idle
// rotation revisits it far more than once a lap, same idea as a destructive
// warning getting interleaved between every other stop.
const GULF_WATCH_PROB = 80;
const GULF_WATCH_INTERVAL = 5;     // serious threat (hurricane / High-risk outlook): repeat visit after every N stops
const GULF_WATCH_INTERVAL_LOW = 9; // a depression / tropical storm in the Gulf still earns repeats, just spaced further apart (each visit is a track+sat pair, so a wider gap keeps the share moderate)
const GULF_WATCH_DWELL_MS = 14_000;

// Heat safety tips ride the same panel as the almanac pages, gated on a live
// NWS heat product (heat.js). A Heat Advisory/Watch airs the page once a lap;
// an Extreme/Excessive Heat *Warning* is dangerous enough that the lap revisits
// it, the same "appointment viewing" weave the Gulf watch uses.
const HEAT_WARNING_INTERVAL = 6;
const HEAT_WARNING_DWELL_MS = 16_000;

// Next-24-hours temperature loop: one pass per airing, a hard step per hour.
const TEMP_LOOP_HOURS = 24;
const TEMP_LOOP_START_MS = FLY_MS + 1_600; // land and read "now" before it moves
const TEMP_LOOP_STEP_MS = 850;
const TEMP_LOOP_HOLD_MS = 3_000;
const TEMP_LOOP_DWELL_MS = TEMP_LOOP_START_MS - FLY_MS + TEMP_LOOP_HOURS * TEMP_LOOP_STEP_MS + TEMP_LOOP_HOLD_MS;
const NATIONAL_MAX_ZOOM = 5.4; // keeps radar on z5 tiles, where the national precip-type grid applies

const ctClock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short', hour: 'numeric' });
const swatch = (color, label) => `<span class="sw" style="background:${color}"></span>${label}`;
const listNames = (list, n) => list.slice(0, n).map(s => s.name).join(', ');

// Year-to-date warnings & watches gets more than the single once-a-lap stop
// almanac/UV/AQI/pollen each get — it's woven back through the rest of the
// lap so it shows up several times, not just once.
const WARNINGS_YTD_INTERVAL = 7;

// Storm-scale warnings get a two-act shot: reflectivity while the camera
// settles, then a switch to single-site base velocity for the back half of the
// dwell — the "is it rotating?" look. Reflectivity stays visible until the
// velocity tiles load, then hides for the remainder of the warning shot.
// Disabled 2026-09-02: velocity map needs rework, pulled from rotation for now.
const VELOCITY_EVENTS = new Set();
const VELOCITY_AT = 0.45; // fraction of the dwell spent on reflectivity first

// Destructive severe and every tornado warning: the rotation returns to it
// between other stops and it holds the shot longer.
const FOCUS_SCORE = 70;
function dwellFor(alert, base) {
  if (alert.score >= 90) return base + 15_000;
  if (alert.score >= FOCUS_SCORE) return base + 8_000;
  return base;
}

export function createDirector({ map, alertsLayer, outlookLayer, popup, forecastPanel, regionBounds, precipScout, radar, reportsLayer, precipFocusLayer, reportsFeed, mcdLayer, mcdFeed, tempsLayer, windLayer, obsFeed, velocityLayer, satelliteLayer, rainfallLayer, droughtLayer, droughtFeed, eroLayer, eroFeed, firewxLayer, firewxFeed, tropicalLayer, tropicalFeed, tropicalStormLayer, tropicalStormFeed, buoycamCard, buoycamFeed, riverLayer, riverFeed, riverWatch, cpcLayer, cpcFeed, almanacFeed, frostFeed, uvFeed, aqiFeed, pollenLayer, pollenFeed, auroraFeed, eclipseFeed, warningsYtdFeed, warningsYtdLayer, instabilityLayer, instabilityFeed, tempField, tempGrid, nationalLayer, nationalFeed }) {
  const chipEl = document.getElementById('outlook-chip');
  const outlookCard = createOutlookCard();
  const wideBounds = regionBounds.pad(1.6); // ERO/fire weather outlook shots need the multi-state pattern
  const outlookBounds = regionBounds.pad(0.7); // convective outlook: closer than wideBounds, still shows the neighboring-state risk pattern

  // Every camera move goes through here so the radar loop can warm the
  // destination's tiles while the shot is still in the air.
  function fly(bounds, maxZoom, flyMs = FLY_MS, padding = {}) {
    // Consecutive panel pages each re-frame the region, usually from right
    // where the camera already sits. Leaflet still runs a flyTo to the same
    // view as a full move (movestart/moveend), and the motion handlers treat
    // it as a flight: the GL basemap drops roads/labels, the flight veil
    // hides every overlay, and the radar loop freezes — a visible "map
    // reload" on air with no camera motion at all. Skip moves that land
    // where we already are. (_getBoundsCenterZoom is the resolver Leaflet's
    // own fitBounds/flyToBounds use, so padding and maxZoom match exactly.)
    const target = map._getBoundsCenterZoom(L.latLngBounds(bounds), { ...padding, ...(maxZoom ? { maxZoom } : {}) });
    const off = map.latLngToContainerPoint(target.center).distanceTo(map.getSize().divideBy(2));
    if (Math.abs(target.zoom - map.getZoom()) < 0.01 && off < 2) return;
    radar?.prewarm(bounds, maxZoom);
    if (flyMs <= 0) {
      // Hard cut: no zoom animation → no CSS-scaled (blurry) frames. Suppress
      // the motion label/road drop across the synchronous move so names and
      // roads are present on arrival instead of blinking out and fading back.
      map._suppressMotionDrop = true;
      map.fitBounds(bounds, { animate: false, ...padding, ...(maxZoom ? { maxZoom } : {}) });
      map._suppressMotionDrop = false;
      return;
    }
    map.flyToBounds(bounds, { duration: flyMs / 1000, ...padding, ...(maxZoom ? { maxZoom } : {}) });
  }

  let active = [];
  let queue = [];      // newly issued warnings awaiting an interrupt tour
  let touring = null;
  let dwellUntil = Infinity; // advance() runs once boot() arms the loop
  let rotIdx = -1;     // warning rotation position: 0 = overview, then warnings, then in-warning reports
  let idlePlan = [];
  let idleIdx = 0;
  let spotIdx = 0; // 7-day city spotlight rotation — next city each idle cycle
  let rainIdx = 0; // rainfall-totals window rotation (24h → 48h → 3-day)
  let satIdx = 0;  // satellite channel rotation (GeoColor loop when daylit → IR loop → WV)
  // Set by the Day 1 categorical stop when Days 1–3 all lack a Marginal+
  // risk: it airs one "no severe risk" card for all three, and the rest of
  // this lap's outlook stops (Day 2/3, hazard probabilities, storm fuel) skip.
  let quietOutlookLap = false;
  // Whether Day 1 is known to carry no Marginal+ risk here. null until SPC
  // answers — unknown is not quiet.
  let day1Clear = null;
  let overviewShowedTemps = false; // the lap's overview was the temperature map
  let loopTimer = null; // 24-hour temperature loop stepping

  // Nothing happening: complete dry radar scan, no alert on the map, no severe
  // risk today. The temperature field and the national shot only air on this —
  // any real weather gets the plain map back.
  const quiet = () => !!precipScout?.dry() && day1Clear === true && !active.some(a => a.geometry);

  // What sits behind a shot that isn't about the map: the color temperature
  // field on a quiet day, otherwise the ambient Day 1 outlook. `chips` false
  // leaves the town chips off (shots with their own). Only for shots whose map
  // numbers are the same reading as the colors: pollen indexes or wind speeds
  // over temperature shading read as temperatures. Returns whether the field
  // is up.
  function backdrop(kind = 'tempF', { chips = true } = {}) {
    const f = quiet() ? tempGrid?.now(kind) : null;
    if (!f) {
      outlookLayer.show('day1');
      return false;
    }
    outlookLayer.hide();
    outlookHidden = true;
    tempField.show(f);
    if (chips) tempsLayer?.show(obsFeed?.get() ?? []);
    return true;
  }

  let buoyIdx = 0; // buoy camera rotation — next nearby buoy each visit
  let almIdx = 0;  // almanac city rotation — next city each idle cycle
  let frostIdx = 0; // frost/growing-season city rotation — next city each idle cycle
  let uvIdx = 0;    // UV index city rotation — next city each idle cycle
  let aqiIdx = 0;   // air quality city rotation — next city each idle cycle
  let pollenIdx = 0; // pollen city rotation — next city each idle cycle
  let riverLastShownAt = 0; // wall-clock time River Watch last aired
  let auroraLastShownAt = 0; // wall-clock time of the last quiet-cycle aurora showing

  function onAlerts({ alerts, added }) {
    active = alerts;

    const fresh = added.filter(announces);
    if (fresh.length) {
      queue.push(...fresh.filter(f => !queue.some(q => q.key === f.key)));
      queue.sort((a, b) => b.score - a.score);
      dwellUntil = 0; // cut the current shot
    }

    if (touring) {
      const live = active.find(a => a.key === touring.key);
      if (!live) {
        touring = null;
        dwellUntil = 0; // toured alert expired/cancelled — move on
      } else {
        // Only re-render the popup on a real update (CON/EXT gets a fresh CAP
        // id) — every poll returns new objects, and re-showing each tick would
        // replay the card animation constantly.
        if (live.id !== touring.id) popup.show(live, false);
        touring = live;
      }
    }
  }

  // A tropical feed changed what the idle rotation should include (a newly
  // named storm, a fresh development area). Force a plan rebuild at the next
  // idle stop instead of waiting up to a full lap for the current plan to wrap.
  // The current shot isn't cut — no jarring on-air jump — so a Gulf storm folds
  // into the rotation within one stop (~15-25 s). A no-op while warnings own the
  // rotation: the idle plan isn't in use then, and it's rebuilt fresh when
  // warnings clear regardless.
  function refreshIdlePlan() {
    idleIdx = idlePlan.length;
  }

  function advance() {
    outlookLayer.peek('day1', 'cat').then(info => { if (info) day1Clear = !(info.worst?.order >= 1); });
    // 1. New warnings pre-empt everything. Announce-only alerts (CONSIDERABLE
    //    flash flood warnings) get this one tour framed wide, then fall back
    //    to the idle plan.
    while (queue.length) {
      const next = queue.shift();
      const live = active.find(a => a.key === next.key);
      if (live) return startTour(live, true, TOUR_DWELL_MS, isTourable(live) ? TOUR_MAX_ZOOM : MINOR_MAX_ZOOM);
    }

    // 2. Active warnings: rotate overview ↔ warnings by severity. When the
    //    top warning is high-end, interleave it so it owns most of the airtime.
    //    Recent reports from INSIDE a warning polygon ride at the end of the
    //    rotation — a spotter confirming the damage is the money shot.
    const warnings = active.filter(isTourable).sort((a, b) => b.score - a.score);
    if (warnings.length) {
      idlePlan = [];
      const solo = warnings.length === 1;
      const cutoff = Date.now() - REPORT_IN_WARN_WINDOW_MS;
      const inWarn = (reportsFeed?.all() ?? [])
        .filter(r => new Date(r.valid).getTime() >= cutoff)
        .filter(r => warnings.some(w => w.geometry && pointInGeometry([r.lon, r.lat], w.geometry)))
        .sort((a, b) => b.priority - a.priority || new Date(b.valid) - new Date(a.valid))
        .slice(0, REPORT_IN_WARN_MAX);

      const rotation = [{ kind: 'overview', dwell: solo ? SOLO_OVERVIEW_DWELL_MS : OVERVIEW_DWELL_MS }];
      const alertStop = (w, base) => ({ kind: 'alert', alert: w, dwell: dwellFor(w, base) });
      if (solo) {
        // Lone warning: mostly stay on it, brief overview resets for context.
        rotation.push(alertStop(warnings[0], SOLO_TOUR_DWELL_MS));
      } else if (warnings[0].score >= FOCUS_SCORE) {
        for (const w of warnings.slice(1)) rotation.push(alertStop(warnings[0], TOUR_DWELL_MS), alertStop(w, TOUR_DWELL_MS));
        rotation.push(alertStop(warnings[0], TOUR_DWELL_MS));
      } else {
        for (const w of warnings) rotation.push(alertStop(w, TOUR_DWELL_MS));
      }
      for (const r of inWarn) rotation.push({ kind: 'report', id: r.id, dwell: REPORT_IN_WARN_DWELL_MS });

      rotIdx = (rotIdx + 1) % rotation.length;
      const stop = rotation[rotIdx];
      if (stop.kind === 'overview') return goOverview(stop.dwell);
      if (stop.kind === 'report') return startReport(stop.id, stop.dwell);
      return startTour(stop.alert, false, stop.dwell);
    }

    // 3. No warnings: idle plan (rebuilt each time it wraps, so new watches /
    //    precip areas / outlook changes get picked up every cycle).
    rotIdx = -1;
    if (idleIdx >= idlePlan.length) {
      idlePlan = buildIdlePlan();
      idleIdx = 0;
    }
    // The national scan takes up to half a minute; start it a few stops early.
    if (quiet() && idlePlan.slice(idleIdx, idleIdx + 5).some(s => s.type === 'national')) nationalFeed.prepare();
    runIdleStep(idlePlan[idleIdx++]);
  }

  function buildIdlePlan() {
    const watches = active
      .filter(a => a.style.watch && a.geometry)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);
    // Lower-tier alerts (flood warnings, special weather statements,
    // advisories): not worth chasing like a severe warning, but each gets a
    // camera visit with the detail card so viewers see what's in effect.
    const minors = active
      .filter(a => a.geometry && !isTourable(a) && !a.style.watch)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
    // Mesoscale Discussions: SPC watching an area (often before a watch). Each
    // gets a wide camera visit with the detail card, like a watch.
    const mcds = mcdFeed ? mcdFeed.get() : [];
    const pois = precipScout ? precipScout.get() : [];
    const reports = reportsFeed ? reportsFeed.get() : [];
    const busy = watches.length > 0 || mcds.length > 0 || pois.length > 0 || minors.length > 0 || reports.length > 0;

    quietOutlookLap = false;
    // The quiet overview rides the satellite (goOverview), and a still frame
    // wears out faster than live radar — 30 s, not the old 45.
    const plan = [{ type: 'overview', dwell: busy ? 25_000 : 30_000 }];
    for (const w of watches) plan.push({ type: 'watch', key: w.key, dwell: 25_000 });
    for (const m of mcds) plan.push({ type: 'mcd', key: m.key, dwell: 22_000 });
    for (const r of reports) plan.push({ type: 'report', id: r.id, dwell: 18_000 });
    for (const m of minors) plan.push({ type: 'minor', key: m.key, dwell: 18_000 });
    for (const p of pois) plan.push({ type: 'poi', poi: p, dwell: 20_000 });
    // Days 1–2 also carry SPC's tornado/wind/hail probabilities — each rides
    // right behind its categorical shot, and self-skips at runtime when no
    // probability area touches the region (the data is peeked when the stop
    // comes up, before anything paints, so a skip never shows on screen).
    const hazardStops = [['torn', `${icon('tornado')} Tornado`], ['wind', `${icon('wind')} Damaging Wind`], ['hail', `${icon('hail')} Large Hail`]];
    plan.push({ type: 'outlook', day: 'day1', label: 'Day 1 Convective Outlook', dwell: busy ? 12_000 : 15_000 });
    for (const [hz, name] of hazardStops) plan.push({ type: 'outlook', day: 'day1', hazard: hz, label: `${name} Threat — Day 1`, dwell: busy ? 9_000 : 12_000 });
    // Storm fuel (CAPE + shear) closes each day's severe set — the "why" behind
    // the risk. Self-skips at runtime unless that day is Marginal or higher
    // and the grid has loaded (so a lap built at boot still carries it).
    if (instabilityFeed) plan.push({ type: 'instability', day: 1, dwell: busy ? 12_000 : 16_000 });
    plan.push({ type: 'outlook', day: 'day2', label: 'Day 2 Convective Outlook', dwell: busy ? 10_000 : 15_000 });
    for (const [hz, name] of hazardStops) plan.push({ type: 'outlook', day: 'day2', hazard: hz, label: `${name} Threat — Day 2`, dwell: busy ? 9_000 : 12_000 });
    if (instabilityFeed) plan.push({ type: 'instability', day: 2, dwell: busy ? 12_000 : 16_000 });
    plan.push({ type: 'outlook', day: 'day3', label: 'Day 3 Convective Outlook', dwell: busy ? 10_000 : 15_000 });
    // Days 4–8 are an any-severe probability only (15% / 30%). Each self-skips
    // like the hazard stops unless an area touches the region — most laps air
    // none, and a quiet Days 1–3 doesn't skip them (a Day 7 area is the
    // heads-up that quiet card would otherwise bury).
    for (const n of [4, 5, 6, 7, 8]) plan.push({ type: 'outlook', day: `day${n}`, hazard: 'prob', extended: true, label: `${icon('storm')} Day ${n} Severe Outlook`, dwell: busy ? 10_000 : 14_000 });
    // Quiet-day depth, in "now → recent past → next 3 days → the week" order:
    // current temps, rainfall totals + the drought picture (a natural pair:
    // who got rain, who still needs it), the regional 3-day outlook, one city's 7 days.
    const obs = obsFeed?.get() ?? [];
    if (obs.length >= 6) plan.push({ type: 'temps', dwell: busy ? 15_000 : 22_000 });
    // Both judge the moment when they come up (quiet map, data in) and skip
    // otherwise, so a lap planned at boot, before the first radar scan, still
    // carries them.
    if (tempGrid) plan.push({ type: 'temp-loop', dwell: TEMP_LOOP_DWELL_MS });
    if (nationalFeed) plan.push({ type: 'national', dwell: 24_000 });
    // Feels-like right after temps, but only when it's a story: heat index
    // hitting 100°+ or wind chill 25°- somewhere, and actually diverging from
    // the plain temp (otherwise it's the temps shot with a different title).
    const feels = obs.filter(o => o.feelsF != null);
    if (feels.length >= 6) {
      const peak = Math.max(...feels.map(o => o.feelsF));
      const chill = Math.min(...feels.map(o => o.feelsF));
      const diverges = feels.some(o => Math.abs(o.feelsF - o.tempF) >= 2);
      if (diverges && (peak >= 100 || chill <= 25)) {
        plan.push({ type: 'feels', hot: peak >= 100, dwell: busy ? 15_000 : 22_000 });
      }
    }
    // Wind & gusts right after the temps cluster, but only when it's a story:
    // gusting to 25+ or a sustained 20+ somewhere. A calm/light-breeze day is
    // already implied by the temps shot — a dedicated wind page then is filler.
    const winds = obs.filter(o => o.windMph != null);
    if (winds.length >= 6) {
      const peakGust = Math.max(...winds.map(o => o.gustMph ?? o.windMph));
      const peakWind = Math.max(...winds.map(o => o.windMph));
      if (peakGust >= 25 || peakWind >= 20) {
        plan.push({ type: 'wind', dwell: busy ? 15_000 : 22_000 });
      }
    }
    // Dew point / "muggy meter" rides right behind wind — but only when it's a
    // talking point: oppressively humid somewhere (peak dew point ≥ 70°) or
    // notably dry across the whole region (even the muggiest station ≤ 50°).
    // The everyday in-between is already implied by the temps shot; a dedicated
    // dew-point page then would just be filler. Southerners feel the dew point
    // more than the raw temperature, so the extreme ends of it are real weather.
    const dews = obs.filter(o => o.dewF != null);
    if (dews.length >= 6) {
      const peakDew = Math.max(...dews.map(o => o.dewF));
      if (peakDew >= 70 || peakDew <= 50) {
        plan.push({ type: 'dewpoint', dwell: busy ? 15_000 : 22_000 });
      }
    }
    // Satellite — the view from space. One GOES channel per cycle; the
    // GeoColor loop is only in the rotation while the sun is up.
    const sat = satelliteLayer?.channels() ?? [];
    if (sat.length) plan.push({ type: 'satellite', channel: sat[satIdx++ % sat.length].key, dwell: busy ? 15_000 : 22_000 });
    // Rainfall stop only when something actually fell (the scan gates it);
    // the accumulation window rotates across cycles so repeats stay fresh.
    const rain = rainfallLayer?.periods() ?? [];
    if (rain.length) plan.push({ type: 'rainfall', period: rain[rainIdx++ % rain.length], dwell: busy ? 15_000 : 22_000 });
    // River Watch rides right behind totals (what fell → what the rivers are
    // doing about it): every lap, and longer, while a river is flooding or
    // forecast to; otherwise a now-and-then quiet-day page.
    if (riverWatch?.flooding().length) plan.push({ type: 'river', dwell: busy ? 20_000 : 30_000 });
    else if (!busy && riverWatch?.ready() && Date.now() - riverLastShownAt >= RIVER_QUIET_MIN_GAP_MS) plan.push({ type: 'river', dwell: 24_000 });
    // Excessive rainfall outlook rides behind the totals (what fell → where
    // flooding rain may fall next) — per outlook day, only when WPC has a
    // risk area over the region.
    for (const day of eroFeed?.days() ?? []) {
      plan.push({ type: 'ero', day, dwell: busy ? 14_000 : 20_000 });
    }
    // Drought shot from D1 (moderate) up — D0 alone is not a story.
    if ((droughtFeed?.worst() ?? -1) >= 1) plan.push({ type: 'drought', dwell: busy ? 14_000 : 20_000 });
    // Fire weather rides right behind drought (same dry-season story) — only
    // when SPC has an Elevated+ area over the region, per outlook day.
    for (const day of firewxFeed?.days() ?? []) {
      plan.push({ type: 'firewx', day, dwell: busy ? 14_000 : 20_000 });
    }
    // A numbered/named system the NHC is actively advising on outranks the
    // generic 7-day outlook — same "is it coming our way" story, but with an
    // actual forecast track and cone instead of a formation-chance polygon.
    // One shot per active system (the service allows up to five per basin;
    // in practice it's almost always zero or one).
    const stormN = tropicalStormFeed?.count() ?? 0;
    for (let i = 0; i < stormN; i++) {
      plan.push({ type: 'tropical-storm', idx: i, dwell: busy ? 16_000 : 24_000 });
      // Follow each track/cone shot with the same system from space — the
      // GeoColor beauty shot. Basin-wide source, so it frames whether the storm
      // is in the Gulf or still far out in the Atlantic.
      plan.push({ type: 'storm-sat', idx: i, dwell: busy ? 13_000 : 18_000 });
      // Then the view from the water: a daylit NOAA buoy camera near the
      // center, when there is one (nights and open-ocean gaps just skip it).
      if (buoycamFeed?.near(tropicalStormFeed.get()[i]).length) {
        plan.push({ type: 'buoycam', idx: i, dwell: busy ? 16_000 : 22_000 });
      }
    }
    // Tropical outlook whenever the Atlantic has a 7-day development area —
    // existence is the gate (no local-overlap test: remnants travel). With
    // several disturbances the basin-wide shot can only headline one, so the
    // camera then visits each area in turn, highest formation chance first.
    const tropN = tropicalFeed?.count() ?? 0;
    if (tropN) {
      plan.push({ type: 'tropical', dwell: busy ? 15_000 : 22_000 });
      if (tropN > 1) {
        for (let r = 0; r < tropN; r++) plan.push({ type: 'tropical-area', rank: r, dwell: busy ? 13_000 : 18_000 });
      }
    }
    if (forecastPanel?.ready()) {
      plan.push({ type: 'forecast', dwell: 30_000 });
      plan.push({ type: 'forecast-city', dwell: busy ? 18_000 : 25_000 });
    }
    // Beyond the 7-day spotlight: CPC's 6–10 & 8–14 day temperature/precip
    // outlooks — the "warmer/wetter than normal next week?" read. One stop per
    // product the region actually leans on; Equal-Chances products self-skip
    // (products() returns only the leaning ones, and the runtime re-checks the
    // lean before painting in case it flattened since the plan was built).
    for (const product of cpcFeed?.products() ?? []) {
      plan.push({ type: 'cpc', product, dwell: busy ? 13_000 : 18_000 });
    }
    // Climate almanac rides the same panel right after the forecast pages —
    // one city per cycle, today's normals + records.
    if (almanacFeed?.ready()) plan.push({ type: 'almanac', dwell: busy ? 18_000 : 25_000 });
    // Frost/freeze & growing-season normals ride right behind the almanac —
    // same panel, one city per cycle, static climate-normal data so it always
    // has something to show once the one-time fetch resolves.
    if (frostFeed?.ready()) plan.push({ type: 'frost', dwell: busy ? 18_000 : 25_000 });
    // UV index and air quality ride right behind frost — same panel, one
    // city per cycle each, both refreshed feeds so always current when ready.
    if (uvFeed?.ready()) plan.push({ type: 'uv', dwell: busy ? 16_000 : 22_000 });
    if (aqiFeed?.ready()) plan.push({ type: 'aqi', dwell: busy ? 16_000 : 22_000 });
    // Pollen rides right behind air quality (the same "what's in the air"
    // story) — every city's index dot on the map, one city's card.
    if (pollenFeed?.ready()) plan.push({ type: 'pollen', dwell: busy ? 16_000 : 22_000 });
    // Heat safety while an NWS heat product is in effect — the "what to do in
    // dangerous heat" page, closing out the health cluster. Advisory/watch get
    // this single stop; a warning also gets woven through the lap below.
    const heat = heatAlert(active);
    if (heat) plan.push({ type: 'heat', dwell: busy ? 16_000 : 22_000 });
    // Freeze safety — the cold-season twin: one stop a lap while a freeze /
    // hard freeze warning or watch is in effect (pipes, pets, plants, people).
    if (freezeAlert(active)) plan.push({ type: 'freeze', dwell: busy ? 16_000 : 22_000 });
    // Aurora / Kp-index outlook rides right behind frost — same panel,
    // national in scope (no locality gate). An actual G1+ storm is real news
    // any cycle; but this far south "all quiet" is the case ~99% of the
    // time, and showing that every cycle would just be repeated filler, so
    // it's throttled to rarer than even the moon-phases closer.
    const aurora = auroraFeed?.get();
    if (aurora?.worstScale >= 1) {
      plan.push({ type: 'aurora', dwell: busy ? 18_000 : 25_000 });
    } else if (aurora && !busy && Date.now() - auroraLastShownAt >= AURORA_QUIET_MIN_GAP_MS) {
      plan.push({ type: 'aurora', dwell: 25_000 });
      auroraLastShownAt = Date.now();
    }
    // Lunar eclipse — a real "look up tonight" event on the rare night one's
    // happening. Unlike the moon-phases closer below, this isn't gated on a
    // quiet cycle: when it's real it outranks routine filler the same way an
    // actual aurora storm does above.
    if (eclipseFeed?.get()) plan.push({ type: 'eclipse', dwell: busy ? 18_000 : 26_000 });
    // Year-to-date warnings & watches — rides every lap like almanac/UV/AQI/
    // pollen above (shorter dwell when busy), not gated on a quiet cycle: a
    // CWA this active rarely if ever has zero watches/MCDs/minors/reports at
    // once, so a !busy gate here meant it almost never aired. Unlike Sun/Moon
    // below, this has something to say even mid-storm-season.
    if (warningsYtdFeed?.ready()) plan.push({ type: 'warnings-ytd', dwell: busy ? 16_000 : 22_000 });
    // Sun & Daylight, then moon phases, close the cycle — both computed
    // locally so always available, and both filler by design: busy idle cycles
    // (watches, MCDs, echoes on radar) skip them to keep the rotation on the
    // weather. The daylight page (gaining/losing daylight, sunrise/sunset) is
    // the natural companion to the moon closer, so they air back to back.
    if (!busy) {
      plan.push({ type: 'sun', dwell: 22_000 });
      plan.push({ type: 'moon', dwell: 22_000 });
    }

    // A Gulf threat gets woven through the whole lap instead of appearing once.
    // Two ways to qualify: the NHC is already tracking a system whose current
    // position sits in the Gulf, or the 7-day outlook still has a High-risk
    // (≥80%) development area over it. The tracked storm is the stronger and
    // more common signal — once a disturbance is numbered it graduates out of
    // the formation outlook, so the prob check alone would miss exactly the
    // system that most warrants the extra airtime. Prefer that storm's own
    // track + cone; a hurricane or High-risk area weaves tighter than a
    // depression/storm.
    const storms = tropicalStormFeed?.get() ?? [];
    const gulfStormIdx = storms.findIndex(s => {
      const fix = s.points[0]?.geometry?.coordinates;
      return fix && bboxesOverlap([fix[0], fix[1], fix[0], fix[1]], GULF_BBOX);
    });
    const topArea = (tropicalFeed?.get()?.areas ?? []).at(-1);
    const topProb = topArea ? parseInt(topArea.properties?.prob7day) || 0 : 0;
    const topBox = topArea ? geometryBounds(topArea.geometry) : null;
    const outlookThreat = topProb >= GULF_WATCH_PROB && bboxesOverlap(topBox, GULF_BBOX);
    if (gulfStormIdx >= 0 || outlookThreat) {
      const gulfStorm = gulfStormIdx >= 0 ? storms[gulfStormIdx] : null;
      // A woven visit is a unit, not a lone shot: the track+cone immediately
      // followed by the from-space satellite view, so the two always play back
      // to back (or the generic outlook shot when nothing's numbered yet).
      const unit = gulfStorm
        ? [{ type: 'tropical-storm', idx: gulfStormIdx, dwell: GULF_WATCH_DWELL_MS },
           { type: 'storm-sat', idx: gulfStormIdx, dwell: GULF_WATCH_DWELL_MS }]
        : [{ type: 'tropical', dwell: GULF_WATCH_DWELL_MS }];
      if (gulfStorm && buoycamFeed?.near(gulfStorm).length) {
        unit.push({ type: 'buoycam', idx: gulfStormIdx, dwell: GULF_WATCH_DWELL_MS + 4_000 });
      }
      const severe = outlookThreat || gulfStorm?.points[0]?.properties?.stormtype === 'HU';
      const interval = severe ? GULF_WATCH_INTERVAL : GULF_WATCH_INTERVAL_LOW;
      weaveThrough(plan, unit, interval);
    }

    // A heat *warning* (not a lesser advisory/watch) is appointment safety
    // messaging: weave the safety-tips page through the lap so it recurs, on top
    // of the single stop already pushed with the health cluster.
    if (heat?.tier === 'warning') {
      weaveThrough(plan, [{ type: 'heat', dwell: HEAT_WARNING_DWELL_MS }], HEAT_WARNING_INTERVAL);
    }

    // Give the YTD warnings card more airtime than a single once-a-lap stop —
    // weave in repeat visits the same way a Gulf threat or a heat warning
    // does, just on a flat schedule instead of being conditional on a live
    // threat.
    if (warningsYtdFeed?.ready()) {
      weaveThrough(plan, [{ type: 'warnings-ytd', dwell: busy ? 16_000 : 22_000 }], WARNINGS_YTD_INTERVAL);
    }
    return plan;
  }

  // Distribute repeat visits of a stop-unit across an already-built plan so an
  // ongoing threat is revisited through the lap instead of airing once. First
  // insert lands right before the Day 1→2→3 convective block, then one every
  // `interval` stops — but never inside a protected run: the convective-outlook
  // progression stays contiguous and a track shot is never split from its
  // satellite, so an insert point inside such a run is nudged to the next clean
  // boundary. The storm-fuel stops sit inside the convective block, so they
  // count as part of it.
  function weaveThrough(plan, unit, interval) {
    const convective = s => s?.type === 'outlook' || s?.type === 'instability';
    const firstOutlook = plan.findIndex(s => s.type === 'outlook');
    let i = firstOutlook >= 1 ? firstOutlook : 2;
    while (i < plan.length) {
      while (i < plan.length &&
        ((convective(plan[i - 1]) && convective(plan[i])) ||
         (plan[i - 1]?.type === 'tropical-storm' && plan[i]?.type === 'storm-sat') ||
         (plan[i - 1]?.type === 'storm-sat' && plan[i]?.type === 'buoycam'))) {
        i++;
      }
      if (i >= plan.length) break;
      plan.splice(i, 0, ...unit);
      i += unit.length + interval;
    }
  }

  // Back to plain reflectivity: cancel a pending mid-shot velocity switch,
  // drop the velocity/rainfall/drought overlays, and restore the ambient
  // outlook if the drought shot hid it. Every shot starts from here.
  let velTimer = null;
  let outlookHidden = false;
  function resetRadarMode({ keepCard = false } = {}) {
    if (velTimer) { clearTimeout(velTimer); velTimer = null; }
    if (loopTimer) { clearTimeout(loopTimer); loopTimer = null; }
    tempField?.hide();
    nationalLayer?.hide();
    if (!keepCard) outlookCard.hide();
    velocityLayer?.hide();
    radar?.setDim(false);
    radar?.setHidden(false);
    alertsLayer.setHidden?.(false);
    satelliteLayer?.hide();
    rainfallLayer?.hide();
    droughtLayer?.hide();
    warningsYtdLayer?.hide();
    eroLayer?.hide();
    firewxLayer?.hide();
    cpcLayer?.hide();
    instabilityLayer?.hide();
    tropicalLayer?.hide();
    tropicalStormLayer?.hide();
    buoycamCard?.hide();
    // Precip-shot extras: the ringed town marker and the GL-label suppression
    // it turns on. Cleared here so any shot that preempts the precip stop
    // (a live warning, a report) lands with the normal named basemap.
    precipFocusLayer?.hide();
    map.setBasemapLabelsHidden?.(false);
    map.setRiversLit?.(false);
    if (outlookHidden) {
      outlookHidden = false;
      outlookLayer.show('day1');
    }
  }

  // Product-map shots (convective/hazard outlooks, ERO, fire wx, CPC, drought,
  // tropical) read as a clean forecast graphic — live radar echoes and warning
  // outlines over them are clutter, and over a Day 3 or 8–14 day map they're
  // the wrong timeframe entirely. resetRadarMode() brings both back.
  function cleanMap() {
    radar?.setHidden(true);
    alertsLayer.setHidden?.(true);
  }

  function runIdleStep(step) {
    // Stops that can self-skip after a peek (hazard probabilities, storm fuel)
    // let the previous outlook shot hold — its outlook card too.
    resetRadarMode({ keepCard: (step.type === 'outlook' && step.hazard) || step.type === 'instability' });
    if (step.type !== 'report') reportsLayer?.highlight(null);
    if (step.type !== 'mcd') mcdLayer?.highlight(null);
    tempsLayer?.hide(); // stops that want the chips put them back up in the same task
    if (step.type !== 'wind') windLayer?.hide();
    if (step.type !== 'river') riverLayer?.hide();
    if (step.type !== 'pollen') pollenLayer?.hide();
    switch (step.type) {
      case 'report': {
        outlookLayer.show('day1'); // reset from any outlook step
        return startReport(step.id, step.dwell);
      }
      case 'mcd': {
        outlookLayer.show('day1'); // reset from any outlook step
        return startMcd(step.key, step.dwell);
      }
      case 'watch': {
        const live = active.find(a => a.key === step.key);
        if (!live) return advance();
        return startTour(live, false, step.dwell, WATCH_MAX_ZOOM);
      }
      case 'minor': {
        const live = active.find(a => a.key === step.key);
        if (!live) return advance();
        return startTour(live, false, step.dwell, MINOR_MAX_ZOOM);
      }
      case 'forecast': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        if (!forecastPanel?.ready()) return advance();
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        const myShot = dwellUntil;
        // The outlook card tags each day with its SPC risk. The Day 1–3
        // categoricals aired earlier this lap, so the peeks are normally
        // cache hits and the previous shot holds only a beat.
        (async () => {
          const [day1, day2, day3] = await Promise.all(['day1', 'day2', 'day3'].map(d => outlookLayer.peek(d, 'cat')));
          if (dwellUntil !== myShot) return;
          if (!forecastPanel.show({ spc: { day1, day2, day3 } })) { dwellUntil = 0; return; }
          // show() already shrank the map + invalidateSize'd, so this fly
          // frames the region in the reduced viewport.
          fly(regionBounds);
        })();
        return;
      }
      case 'forecast-city': {
        // Runs right after the outlook, so the panel is usually already open —
        // the content swap (region → one city's week) reads as a page turn.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        if (!forecastPanel?.showCity(spotIdx++)) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'almanac': {
        // Third page in the panel sequence: today's normals + records for one
        // city, rotating through the climate cities cycle by cycle.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        const cities = almanacFeed?.get() ?? [];
        if (!cities.length) return advance();
        const c = cities[almIdx++ % cities.length];
        const nowF = (obsFeed?.get() ?? []).find(o => o.id === c.obsId)?.tempF ?? null;
        if (!forecastPanel?.showAlmanac(c, { nowF, dateLabel: almanacFeed.dateLabel() })) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'frost': {
        // Rides right after the almanac page: one city's freeze normals +
        // growing season, rotating through the climate cities cycle by cycle.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        const cities = frostFeed?.get() ?? [];
        if (!cities.length) return advance();
        const c = cities[frostIdx++ % cities.length];
        if (!forecastPanel?.showFrost(c)) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'uv': {
        // Rides right after the frost page: one city's EPA daily UV Index
        // forecast, rotating through the climate cities cycle by cycle.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        const cities = uvFeed?.get() ?? [];
        if (!cities.length) return advance();
        const c = cities[uvIdx++ % cities.length];
        if (!forecastPanel?.showUv(c)) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'aqi': {
        // Rides right after the UV page: one city's current US AQI, rotating
        // through the climate cities cycle by cycle.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        const cities = aqiFeed?.get() ?? [];
        if (!cities.length) return advance();
        const c = cities[aqiIdx++ % cities.length];
        if (!forecastPanel?.showAqi(c)) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'pollen': {
        // Rides right after the AQI page: one city's pollen card in the
        // panel while the map keeps every climate city's index dot up —
        // regional intensity and local allergen detail in one shot.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        outlookLayer.show('day1'); // no temperature colors under pollen numbers
        const cities = pollenFeed?.get() ?? [];
        if (!cities.length) return advance();
        const c = cities[pollenIdx++ % cities.length];
        if (!forecastPanel?.showPollen(c)) return advance();
        pollenLayer?.show(cities);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'aurora': {
        // Rides right after the pollen page: current Kp/G-scale + the 3-day
        // outlook. National product, so no city rotation — one page.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        if (!forecastPanel?.showAurora(auroraFeed?.get())) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'eclipse': {
        // Rides right after the aurora page (or on its own if aurora's
        // quiet): tonight's eclipse timeline + local viewing chance. Live
        // only when data/lunar-eclipse.js has an active event.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        if (!forecastPanel?.showEclipse(eclipseFeed?.get())) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'heat': {
        // Heat-safety tips while an NWS heat product is in effect. Re-read the
        // live alerts here — the plan may be minutes old and the heat could
        // have expired (or a hotter tier come up) since it was built.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        const heat = heatAlert(active);
        if (!heat || !forecastPanel?.showHeat(heat)) return advance();
        fly(regionBounds);
        // Strobe the affected heat polygons white ↔ their tier color for the
        // whole card — the same attention flash a newly issued warning gets,
        // held for the full dwell (not the default ~10 s) so viewers can place
        // the area while the tips are up.
        for (const key of heat.keys) alertsLayer.flash(key, FLY_MS + step.dwell);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'freeze': {
        // Freeze-safety tips — same shot as 'heat', re-reading the live alerts
        // in case the freeze expired since the plan was built.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        const freeze = freezeAlert(active);
        if (!freeze || !forecastPanel?.showFreeze(freeze)) return advance();
        fly(regionBounds);
        for (const key of freeze.keys) alertsLayer.flash(key, FLY_MS + step.dwell);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'warnings-ytd': {
        // Year-to-date season recap from the IEM VTEC archive: the panel
        // carries the counts, the map shades each county by storm warnings.
        // Clean map like the other product shots — the outlook's risk fills
        // and live radar would muddy the county shading.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        const ytd = warningsYtdFeed?.get();
        if (!forecastPanel?.showWarningsYtd(ytd)) return advance();
        warningsYtdLayer?.show(ytd);
        outlookLayer.hide();
        outlookHidden = true;
        cleanMap();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'sun': {
        // Quiet-cycle closer on the same panel, paired with the moon page:
        // today's sunrise/sunset, day length, and the gaining/losing-daylight
        // trend, all computed locally (no feed to wait on).
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        if (!forecastPanel?.showSun()) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'moon': {
        // Quiet-cycle closer on the same panel: tonight's moon + the next
        // four principal phases, computed locally (no feed to wait on).
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        backdrop();
        if (!forecastPanel?.showMoon()) return advance();
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'instability': {
        if (quietOutlookLap) return advance();
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        const myShot = dwellUntil;
        // Clean up front, like the outlook stops: resetRadarMode() just put
        // radar and warnings back, and a skip leaves the previous outlook
        // holding until the next tick — with live echoes over it otherwise.
        cleanMap();
        (async () => {
          // Gate on SPC before painting (same peek-then-paint as the hazard
          // stops): fuel without a Marginal+ risk is a non-story, and a skip
          // must never flash the shading. The peek is a cache hit — the
          // categorical just aired.
          const cat = await outlookLayer.peek(`day${step.day}`, 'cat');
          if (dwellUntil !== myShot) return;
          const f = cat?.worst?.order >= 1 ? instabilityFeed?.frame(step.day) : null;
          if (!f) { dwellUntil = 0; return; }
          outlookCard.hide();
          outlookLayer.hide(); // risk fills run the same green→red ramp
          outlookHidden = true;
          const legend = instabilityLayer.show(f)
            .map(m => `<span class="sw" style="background:${m.color}"></span>${m.label}`)
            .join(' ');
          const peak = f.peak.cape >= 250
            ? `Peak: <b style="color:${capeColor(f.peak.cape)}">${f.peak.cape.toLocaleString()} J/kg</b> ${nearestPlaceLabel(f.peak.lat, f.peak.lon)}`
            : 'Little instability over the region';
          showChip(`${icon('lightning')} Storm Fuel — ${f.label}<span class="sub">${peak} · strongest shear <b>${f.maxShear} kt</b></span>` +
            `<span class="sub">${legend} J/kg &nbsp;·&nbsp; arrows: wind shear (kt) &nbsp;·&nbsp; HRRR/GFS model</span>`);
          fly(regionBounds);
        })();
        return;
      }
      case 'temp-loop': {
        // Rebuilt from the grid now — the plan may be minutes old, and so may
        // the quiet spell that earned the stop.
        const frames = tempGrid?.forecast(TEMP_LOOP_HOURS);
        const winter = frames && tempGrid.winter(frames);
        if (!frames || !(quiet() || winter)) return advance();
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        outlookLayer.hide();
        outlookHidden = true;
        cleanMap(); // a forecast map — live echoes would be the wrong hour
        const towns = frames.flatMap(f => f.towns.map(t => ({ ...t, time: f.time })));
        const low = towns.reduce((a, b) => (b.tempF < a.tempF ? b : a));
        const high = towns.reduce((a, b) => (b.tempF > a.tempF ? b : a));
        const local = frames.flatMap(f => f.inRegion.map(k => f.values[k]));
        const key = { label: 'forecast', span: [Math.min(...local), Math.max(...local)] };
        const has = type => frames.some(f => f.precip?.[type].some(v => v >= PRECIP_MIN_MM));
        const legend = [has('rain') && swatch(PRECIP_COLORS.rain, 'Rain'), has('snow') && swatch(PRECIP_COLORS.snow, 'Snow'),
          has('snow') && has('rain') && swatch(PRECIP_COLORS.mix, 'Mix'), has('ice') && swatch(PRECIP_COLORS.ice, 'Freezing rain')].filter(Boolean).join(' ');
        const extreme = (label, t) => `${label}: <b style="color:${tempColor(t.tempF)}">${t.tempF}°</b> ${t.city}, ${ctClock.format(t.time)}`;
        showChip(`${icon('clock')} Next 24 Hours<div class="loop-clock"><b></b><span><i></i></span></div>` +
          `<span class="sub">${extreme('Coldest', low)} &nbsp;·&nbsp; ${extreme('Warmest', high)}</span>` +
          (winter ? `<span class="sub winter">${icon(winter.type === 'Snow' ? 'snow' : 'ice')} ${winter.type} possible ${winter.place}, ${ctClock.format(winter.time)}</span>` : '') +
          `<span class="sub">${legend ? `${legend} &nbsp;·&nbsp; ` : ''}HRRR/GFS model</span>`);
        const clockEl = chipEl?.querySelector('.loop-clock b');
        const barEl = chipEl?.querySelector('.loop-clock i');
        const put = (i) => {
          tempField.show(frames[i], key);
          tempsLayer?.update(frames[i].towns);
          if (clockEl) clockEl.textContent = i ? ctClock.format(frames[i].time) : 'Now';
          if (barEl) barEl.style.transform = `scaleX(${i / (frames.length - 1)})`;
          if (i < frames.length - 1) loopTimer = setTimeout(() => put(i + 1), i ? TEMP_LOOP_STEP_MS : TEMP_LOOP_START_MS);
        };
        tempsLayer?.show(frames[0].towns);
        put(0);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'national': {
        const natl = nationalFeed?.get();
        if (!natl || !quiet()) return advance(); // dry nationwide, scan failed, or weather showed up here
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        outlookLayer.hide(); // the national risk areas are their own story
        outlookHidden = true;
        const bounds = L.latLngBounds(nationalFeed.bounds);
        nationalLayer.show(natl, Math.min(map.getBoundsZoom(bounds), NATIONAL_MAX_ZOOM));
        const { rain, snow, warned } = natl;
        const lines = [];
        if (rain.length) {
          // Lead with the strongest echoes; without any, the most widespread rain.
          const peak = rain.reduce((a, b) => (b.heavy > a.heavy ? b : a));
          const heavy = peak.heavy >= 6;
          const lead = heavy ? peak : rain[0];
          const rest = rain.filter(r => r !== lead);
          lines.push(`${heavy ? 'Heaviest rain' : 'Most rain'}: <b>${lead.name}</b>${rest.length ? ` · also ${listNames(rest, 3)}` : ''}`);
        }
        if (snow.length) lines.push(`${icon('snow')} Snow: <b>${listNames(snow, 4)}</b>`);
        if (warned.length) lines.push(`${icon('ice')} Winter storm, ice or blizzard warnings: <b>${warned.slice(0, 8).join(', ')}${warned.length > 8 ? ` +${warned.length - 8} more` : ''}</b>`);
        showChip(`${icon('radar')} Where’s the Weather?<span class="sub">Dry here in the ArkLaTex — radar across the country</span>` +
          lines.map(l => `<span class="sub">${l}</span>`).join('')); // colors: ui/radar-key.js
        chipEl?.classList.add('left'); // off Florida, onto Mexico
        fly(bounds, NATIONAL_MAX_ZOOM);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'temps': {
        if (overviewShowedTemps && quiet()) return advance(); // the overview was this same map
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        if (!backdrop()) tempsLayer?.show(obsFeed?.get() ?? []);
        showChip(`${icon('hot')} Current Temperatures<span class="sub">NWS observations</span>`);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'feels': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        outlookLayer.show('day1');
        // Recompute the extreme from live obs — the plan may be minutes old.
        const feels = (obsFeed?.get() ?? []).filter(o => o.feelsF != null);
        if (feels.length < 6) return advance();
        backdrop('feelsF', { chips: false });
        tempsLayer?.show(feels, 'feelsF');
        const ext = feels.reduce((a, b) =>
          (step.hot ? b.feelsF > a.feelsF : b.feelsF < a.feelsF) ? b : a);
        showChip(step.hot
          ? `${icon('hot')} Feels Like — Heat Index<span class="sub">Peak: <b>${ext.feelsF}°</b> at ${ext.city} · temperature + humidity</span>`
          : `${icon('freeze')} Feels Like — Wind Chill<span class="sub">Coldest: <b>${ext.feelsF}°</b> at ${ext.city} · temperature + wind</span>`);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'wind': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        outlookLayer.show('day1');
        // Recompute the peak from live obs — the plan may be minutes old, and
        // a lull since it was built means this shot no longer has a story.
        const winds = (obsFeed?.get() ?? []).filter(o => o.windMph != null);
        if (winds.length < 6) return advance();
        const peak = winds.reduce((a, b) =>
          (b.gustMph ?? b.windMph) > (a.gustMph ?? a.windMph) ? b : a);
        const peakVal = peak.gustMph ?? peak.windMph;
        if (peakVal < 20) return advance();
        windLayer?.show(winds);
        const gusting = peak.gustMph != null && peak.gustMph > peak.windMph;
        showChip(gusting
          ? `${icon('wind')} Wind &amp; Gusts<span class="sub">Peak gust: <b>${peak.gustMph} mph</b> at ${peak.city} · NWS observations</span>`
          : `${icon('wind')} Wind &amp; Gusts<span class="sub">Strongest: <b>${peak.windMph} mph</b> at ${peak.city} · NWS observations</span>`);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'dewpoint': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        outlookLayer.show('day1');
        // Re-read live obs — the plan may be minutes old, and the muggy/dry
        // extreme that earned this shot could have eased since it was built.
        const dews = (obsFeed?.get() ?? []).filter(o => o.dewF != null);
        if (dews.length < 6) return advance();
        const peakDew = Math.max(...dews.map(o => o.dewF));
        if (peakDew < 70 && peakDew > 50) return advance(); // back to everyday humidity
        backdrop('dewF', { chips: false });
        tempsLayer?.show(dews, 'dewF', dewColor);
        if (peakDew >= 70) {
          const peak = dews.reduce((a, b) => (b.dewF > a.dewF ? b : a));
          showChip(`${icon('drop')} Dew Point — Muggy Meter<span class="sub">Peak: <b style="color:${dewColor(peak.dewF)}">${peak.dewF}°</b> at ${peak.city} · ${dewLabel(peak.dewF)} · NWS observations</span>`);
        } else {
          const driest = dews.reduce((a, b) => (b.dewF < a.dewF ? b : a));
          showChip(`${icon('drop')} Dew Point — Comfort Check<span class="sub">Down to <b style="color:${dewColor(driest.dewF)}">${driest.dewF}°</b> at ${driest.city} · dry, comfortable air · NWS observations</span>`);
        }
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'satellite': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const ch = satelliteLayer?.show(step.channel);
        if (!ch) return advance();
        outlookLayer.hide(); // full-frame imagery — risk fills bleeding through read as color cast
        outlookHidden = true;
        const span = !ch.spanMin ? '' : ch.spanMin >= 120 ? ' · past 2 hours' : ch.spanMin >= 90 ? ` · past ${ch.spanMin} min` : ' · past hour';
        showChip(`${icon('satellite')} ${ch.label}<span class="sub">${ch.sub} · GOES-East${span}</span>`);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'rainfall': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        outlookLayer.show('day1');
        const p = step.period;
        // Radar hides only once the totals tiles are painted — both are precip
        // palettes, but a brief overlap beats holes in the map on air.
        rainfallLayer.show(p.key, () => radar?.setHidden(true));
        showChip(`${icon('rain')} ${p.label} Totals<span class="sub">Heaviest: ${formatInches(p.maxMm)} ${p.place} · MRMS radar estimate</span>${legendHtml()}`);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'river': {
        // One river's cross-section and forecast in the panel; every main
        // river's level on the map, with the rivers themselves lit up.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        hideChip();
        outlookLayer.show('day1');
        const r = riverWatch?.next();
        if (!r || !forecastPanel?.showRiver(r)) return advance();
        riverLastShownAt = Date.now();
        map.setRiversLit?.(true);
        riverLayer?.show(riverWatch.all(), r.lid, riverFeed?.get() ?? []);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'drought': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const info = droughtLayer?.show(droughtFeed?.get() ?? []);
        if (!info) return advance(); // data gone since the plan was built
        outlookLayer.hide(); // outlook risk fills run the same color ramp
        outlookHidden = true;
        cleanMap();
        const legend = info.legend
          .map(m => `<span class="sw" style="background:${m.color}"></span>D${m.dm}`)
          .join(' ');
        const asOf = formatDate(droughtFeed?.releaseDate?.());
        const asOfTxt = asOf ? ` &nbsp;·&nbsp; as of ${asOf}` : '';
        showChip(`${icon('river-low')} U.S. Drought Monitor<span class="sub">Worst locally: <b style="color:${info.worst.chip}">${info.worst.label}</b>${asOfTxt}</span><span class="sub">${legend} &nbsp;·&nbsp; burn bans common in D2+ counties</span>`);
        fly(regionBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'ero': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const worst = eroFeed?.worst(step.day);
        const info = worst && eroLayer?.show(eroFeed.get(step.day));
        if (!info) return advance(); // area gone since the plan was built
        outlookLayer.hide(); // convective risk fills run the same green→red ramp
        outlookHidden = true;
        cleanMap();
        const dayNum = step.day.slice(3);
        const legend = info.legend
          .map(m => `<span class="sw" style="background:${m.color}"></span>${m.label}`)
          .join(' ');
        showChip(`${icon('flash-flood')} Day ${dayNum} Excessive Rainfall Outlook<span class="sub">Highest locally: <b style="color:${worst.chip}">${worst.label} Risk (${worst.prob})</b></span><span class="sub">${legend} &nbsp;·&nbsp; rain exceeding flash flood guidance — WPC</span>`);
        fly(wideBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'firewx': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const worst = firewxFeed?.worst(step.day);
        const info = worst && firewxLayer?.show(firewxFeed.get(step.day), wideBounds);
        if (!info) return advance(); // area gone since the plan was built
        outlookLayer.hide(); // convective risk fills run the same orange/red ramp
        outlookHidden = true;
        cleanMap();
        const dayNum = step.day === 'day1' ? '1' : '2';
        const legend = info.legend
          .map(m => `<span class="sw" style="background:${m.color}"></span>${m.label}`)
          .join(' ');
        showChip(`${icon('fire')} Day ${dayNum} Fire Weather Outlook<span class="sub">Highest locally: <b style="color:${worst.chip}">${worst.label} Fire Risk</b></span><span class="sub">${legend} &nbsp;·&nbsp; gusty wind + low humidity — SPC</span>`);
        fly(wideBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'cpc': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const lean = cpcFeed?.lean(step.product);
        const info = lean && cpcLayer?.show(step.product, cpcFeed.get(step.product));
        if (!info) return advance(); // region went Equal-Chances since the plan was built
        outlookLayer.hide(); // the convective risk fills would clash with this ramp
        outlookHidden = true;
        cleanMap();
        const metric = metricOf(step.product);
        const range = step.product.startsWith('610') ? '6–10 Day' : '8–14 Day';
        const dir = cpcDir(metric, lean.cat);
        const title = metric === 'temp'
          ? `${icon('hot')} ${range} Temperature Outlook`
          : `${icon('rain')} ${range} Precipitation Outlook`;
        const legend = info.legend
          .map(m => `<span class="sw" style="background:${m.color}"></span>${m.label}`)
          .join(' ');
        const valid = cpcFeed.valid(step.product);
        const window = valid && formatDate(valid.start) && formatDate(valid.end)
          ? ` &nbsp;·&nbsp; valid ${formatDate(valid.start)} – ${formatDate(valid.end)}` : '';
        const side = lean.cat === 'Above' ? 'above' : 'below';
        showChip(`${title}<span class="sub">Leaning <b style="color:${dir.chip}">${dir.dir}</b> — ${lean.prob}% chance ${side} normal locally</span><span class="sub">${legend}${window} &nbsp;·&nbsp; CPC</span>`);
        fly(wideBounds);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'tropical-storm': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const storm = (tropicalStormFeed?.get() ?? [])[step.idx];
        const info = storm && tropicalStormLayer?.show(storm);
        if (!info) return advance(); // advisory dropped since the plan was built
        outlookLayer.hide(); // convective risk fills run a similar color ramp
        outlookHidden = true;
        cleanMap();
        const wind = `${info.windMph} mph${info.gustMph > info.windMph ? ` (gusts ${info.gustMph})` : ''}`;
        const move = info.moveDir
          ? `Moving ${info.moveDir} at ${info.moveMph} mph`
          : 'Nearly stationary';
        // When NHC has posted coastal watches/warnings, call them out on their
        // own line with the official-color swatches — the "is my coast under
        // one?" read that matters most locally.
        const wwLine = info.warnings?.length
          ? `<span class="sub">${info.warnings.map(m => `<span class="sw" style="background:${m.color}"></span>${m.label}`).join(' &nbsp; ')} — coastal watches/warnings in effect</span>`
          : '';
        showChip(`${icon('hurricane')} ${info.title}<span class="sub">Max sustained: <b style="color:${info.chip}">${wind}</b> &nbsp;·&nbsp; ${move}</span><span class="sub">Advisory ${info.advisNum} · ${info.advDate} &nbsp;·&nbsp; forecast track &amp; cone of uncertainty — NHC</span>${wwLine}`);
        const b = L.latLngBounds(boundsToLeaflet(GULF_BBOX)).extend(regionBounds);
        if (info.bbox) b.extend(L.latLngBounds(boundsToLeaflet(info.bbox)));
        fly(b.pad(0.05));
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'storm-sat': {
        // The active system from space: GIBS GeoColor framed on the storm, a
        // true-color companion to the track/cone shot just before it. No track
        // overlay — that shot already carried it; this is the raw satellite look.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const storm = (tropicalStormFeed?.get() ?? [])[step.idx];
        if (!storm?.points?.length) return advance(); // advisory dropped since the plan was built
        const ch = satelliteLayer?.show('geocolor');
        if (!ch) return advance();
        outlookLayer.hide(); // full-frame imagery — risk fills bleeding through read as color cast
        outlookHidden = true;
        const name = storm.points[0].properties.stormname || 'Tropical system';
        showChip(`${icon('satellite')} ${name} from space<span class="sub">${ch.sub} · GOES-East GeoColor — NASA GIBS</span>`);
        // Frame the storm itself: union of the cone, track, and forecast fixes,
        // then a minimum ~6° box so even a single-fix depression fills the frame.
        const boxes = [storm.cone?.geometry, storm.track?.geometry, ...storm.points.map(p => p.geometry)]
          .map(geometryBounds).filter(Boolean);
        const b = L.latLngBounds();
        boxes.forEach(x => b.extend(L.latLngBounds(boundsToLeaflet(x))));
        if (!b.isValid()) return advance();
        const c = b.getCenter();
        b.extend([c.lat + 3, c.lng + 3]).extend([c.lat - 3, c.lng - 3]);
        fly(b.pad(0.08));
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'buoycam': {
        // One nearby buoy's six-camera panorama + its wind/waves, over the
        // GeoColor view framed on buoy and storm center together (left of the
        // card). Rotates through the nearby buoys visit by visit.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        hideChip();
        const storm = (tropicalStormFeed?.get() ?? [])[step.idx];
        const buoys = buoycamFeed?.near(storm) ?? [];
        if (!buoys.length) return advance(); // dark for the night / storm moved on since the plan was built
        const buoy = buoys[buoyIdx++ % buoys.length];
        if (!satelliteLayer?.show('geocolor')) return advance();
        outlookLayer.hide();
        outlookHidden = true;
        cleanMap(); // radar/warning outlines over open Gulf clutter the buoy pin
        const name = storm.points[0].properties.stormname?.replace(/^(Hurricane|Tropical Storm|Tropical Depression|Potential Tropical Cyclone|Post-Tropical Cyclone) /, '') || null;
        if (!buoycamCard?.show(buoy, { stormName: name, photoPromise: buoycamFeed.photo(buoy), obsPromise: buoycamFeed.observations(buoy.id) })) return advance();
        const [lon, lat] = storm.points[0].geometry.coordinates;
        const b = L.latLngBounds([[buoy.lat, buoy.lon], [lat, lon]]);
        const c = b.getCenter();
        b.extend([c.lat + 2.5, c.lng + 2.5]).extend([c.lat - 2.5, c.lng - 2.5]);
        fly(b.pad(0.1), undefined, FLY_MS, { paddingBottomRight: [800, 0] });
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'tropical': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const data = tropicalFeed?.get() ?? { areas: [], points: [] };
        const info = tropicalLayer?.show(data);
        if (!info) return advance(); // basin went quiet since the plan was built
        outlookLayer.hide(); // convective risk fills run the same yellow→red ramp
        outlookHidden = true;
        cleanMap();
        const legend = info.legend
          .map(m => `<span class="sw" style="background:${m.color}"></span>${m.label}`)
          .join(' ');
        const n = data.areas.length;
        const head = n > 1
          ? `${n} areas to watch — highest 7-day formation chance:`
          : 'Highest 7-day formation chance:';
        showChip(`${icon('hurricane')} Tropical Weather Outlook<span class="sub">${head} <b style="color:${info.top.chip}">${info.top.prob}% (${info.top.label})</b></span><span class="sub">${legend} &nbsp;·&nbsp; ✕ current location — NHC</span>`);
        // Gulf always in frame, stretched to reach the region and any area
        // sitting outside it (a Caribbean or open-Atlantic wave stays visible).
        const b = L.latLngBounds(boundsToLeaflet(GULF_BBOX)).extend(regionBounds);
        if (info.bbox) b.extend(L.latLngBounds(boundsToLeaflet(info.bbox)));
        fly(b.pad(0.05));
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'tropical-area': {
        // Per-disturbance follow-up to the basin-wide shot: the camera moves
        // in on one development area (the rest stay dimmed for context) with
        // that disturbance's own formation chances on the chip.
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        const data = tropicalFeed?.get() ?? { areas: [], points: [] };
        // Rank 0 = highest chance; areas arrive sorted ascending. Anything
        // that shrank away since the plan was built (or down to one area,
        // which the overview already covered fully) skips.
        const idx = data.areas.length - 1 - step.rank;
        const info = data.areas.length > 1 && idx >= 0
          ? tropicalLayer?.show(data, idx) : null;
        if (!info?.focus) return advance();
        outlookLayer.hide(); // convective risk fills run the same yellow→red ramp
        outlookHidden = true;
        cleanMap();
        showChip(`${icon('hurricane')} Disturbance ${step.rank + 1} of ${data.areas.length}<span class="sub">7-day formation chance: <b style="color:${info.focus.chip}">${info.focus.prob7}% (${info.focus.label})</b> &nbsp;·&nbsp; next 48 hours: ${info.focus.prob2}%</span><span class="sub">✕ current location &nbsp;·&nbsp; potential development area — NHC</span>`);
        fly(L.latLngBounds(boundsToLeaflet(info.focus.bbox)).pad(0.35), 7);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'poi': {
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        outlookLayer.show('day1');
        // Clean map for the precip shot: hide the GL city names so the only
        // label on air is our own ringed town (avoids a duplicate name).
        map.setBasemapLabelsHidden?.(true);
        precipFocusLayer?.show(step.poi.place);
        showChip(`${icon(step.poi.snow ? 'snow' : 'radar')} Tracking ${step.poi.snow ? 'snow' : 'precipitation'}<span class="sub">${step.poi.placeLabel}</span>`);
        fly(L.latLngBounds(boundsToLeaflet(step.poi.bounds)).pad(0.15), POI_MAX_ZOOM);
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        return;
      }
      case 'outlook': {
        if (quietOutlookLap && !step.extended && (step.hazard || step.day !== 'day1')) return advance();
        touring = null;
        popup.hide();
        alertsLayer.highlight(null);
        forecastPanel?.hide();
        dwellUntil = Date.now() + FLY_MS + step.dwell;
        // The fetches resolve mid-shot; if a fresh warning pre-empted the shot
        // meanwhile, dwellUntil has moved and the result belongs to a dead shot.
        const myShot = dwellUntil;
        const hazard = step.hazard ?? 'cat';
        // Clean the frame up front, not after the peek: a hazard stop that
        // skips (no local threat) leaves the previous outlook holding on
        // screen, and resetRadarMode() would otherwise have put radar and
        // warnings back over it while the peek was in flight.
        cleanMap();
        (async () => {
          // Quiet day, and Days 1–3 all clear: one card over the temperature
          // map, rather than pulling back to an empty outlook.
          if (step.day === 'day1' && !step.hazard && quiet()) {
            const all = await Promise.all(['day1', 'day2', 'day3'].map(d => outlookLayer.peek(d, 'cat')));
            if (dwellUntil !== myShot) return;
            if (all.every(r => r && !(r.worst?.order >= 1)) && backdrop()) {
              quietOutlookLap = true;
              hideChip();
              fly(regionBounds);
              outlookCard.showQuiet(all.map((info, i) => ({ n: String(i + 1), info })));
              return;
            }
          }
          if (step.hazard) {
            // Peek before painting or moving the camera — a threat that
            // exists nationally but not locally must skip without ever
            // flashing its fills on screen (the previous shot just holds an
            // extra beat).
            const peeked = await outlookLayer.peek(step.day, hazard);
            if (dwellUntil !== myShot) return;
            if (!peeked?.worst) { dwellUntil = 0; return; }
          }
          fly(outlookBounds);
          const info = await outlookLayer.show(step.day, { emphasize: true, hazard });
          if (dwellUntil !== myShot) return;
          if (step.hazard) {
            if (!info?.worst) { dwellUntil = 0; return; }
            outlookCard.hide();
            const legend = info.legend
              .map(m => `<span class="sw" style="background:${m.color}"></span>${m.label}`)
              .join(' ');
            if (step.extended) {
              // SPC's Days 4–8 tiers line up with the categorical scale:
              // 15% ≈ Slight (Level 2), 30% ≈ Enhanced (Level 3).
              const date = outlookDate(info);
              const tiers = info.legend
                .map(m => `<span class="sw" style="background:${m.color}"></span>${m.label} ≈ ${m.label === '30%' ? `${CATEGORICAL.ENH.label} (Level 3 of 5)` : `${CATEGORICAL.SLGT.label} (Level 2 of 5)`}`)
                .join(' &nbsp; ');
              showChip(`${step.label}${date ? ` · ${date}` : ''}<span class="sub">Highest locally: <b style="color:${info.worst.color}">${info.worst.label}</b> chance of severe storms within 25 mi of a point</span><span class="sub">${tiers} &nbsp;·&nbsp; SPC</span>`);
              return;
            }
            const sig = info.sig ? ' &nbsp;·&nbsp; hatched: intense potential' : '';
            showChip(`${step.label}<span class="sub">Highest locally: <b style="color:${info.worst.color}">${info.worst.label}</b> chance within 25 mi of a point</span><span class="sub">${legend}${sig} &nbsp;·&nbsp; SPC</span>`);
            return;
          }
          if (!info) { showChip(step.label); return; }
          if (info.worst?.order >= 1) {
            // Risk over the region: the card ranks the day's threats.
            const threats = await peekThreats(outlookLayer, step.day);
            if (dwellUntil !== myShot) return;
            hideChip();
            outlookCard.showRisk(step.day, info, threats);
            return;
          }
          // No severe risk. Day 1 checks Days 2–3 too and, when they're
          // quiet as well, airs one card for all three instead of three
          // near-identical empty maps.
          let days = [{ n: step.day.slice(3), info }];
          if (step.day === 'day1') {
            const rest = await Promise.all(['day2', 'day3'].map(d => outlookLayer.peek(d, 'cat')));
            if (dwellUntil !== myShot) return;
            if (rest.every(r => r && !(r.worst?.order >= 1))) {
              quietOutlookLap = true;
              days = [...days, { n: '2', info: rest[0] }, { n: '3', info: rest[1] }];
            }
          }
          hideChip();
          outlookCard.showQuiet(days);
        })();
        return;
      }
      default: { // overview
        hideChip();
        return goOverview(step.dwell); // goOverview restores the ambient outlook
      }
    }
  }

  // Camera visit to a Local Storm Report pin — used by both the idle plan and
  // the warning rotation (for reports inside an active warning polygon).
  function startReport(id, dwell) {
    const live = (reportsFeed?.all() ?? []).find(r => r.id === id);
    if (!live) return advance();
    resetRadarMode();
    touring = null;
    alertsLayer.highlight(null);
    mcdLayer?.highlight(null);
    tempsLayer?.hide();
    windLayer?.hide();
    riverLayer?.hide();
    pollenLayer?.hide();
    forecastPanel?.hide();
    hideChip();
    reportsLayer?.highlight(live.id);
    popup.showReport(live);
    fly(L.latLng(live.lat, live.lon).toBounds(REPORT_BOX_M), REPORT_MAX_ZOOM, CUT_FLY_MS);
    dwellUntil = Date.now() + CUT_FLY_MS + dwell;
  }

  // Camera visit to a Mesoscale Discussion outline — idle plan only (MCDs are
  // context, not something to chase mid-warning). Frames the whole outline wide
  // and shows the detail card with SPC's summary.
  function startMcd(key, dwell) {
    const live = (mcdFeed?.all() ?? []).find(m => m.key === key);
    if (!live || !live.bounds) return advance();
    resetRadarMode();
    touring = null;
    alertsLayer.highlight(null);
    reportsLayer?.highlight(null);
    tempsLayer?.hide();
    windLayer?.hide();
    riverLayer?.hide();
    pollenLayer?.hide();
    forecastPanel?.hide();
    hideChip();
    mcdLayer?.highlight(live.key);
    popup.showMcd(live);
    fly(L.latLngBounds(boundsToLeaflet(live.bounds)).pad(0.25), MCD_MAX_ZOOM, CUT_FLY_MS);
    dwellUntil = Date.now() + CUT_FLY_MS + dwell;
  }

  function startTour(alert, isNew, dwell = TOUR_DWELL_MS, maxZoom = TOUR_MAX_ZOOM) {
    resetRadarMode();
    outlookLayer.show('day1'); // an emphasized hazard/outlook shot must not linger under the warning
    touring = alert;
    hideChip();
    reportsLayer?.highlight(null);
    mcdLayer?.highlight(null);
    tempsLayer?.hide();
    windLayer?.hide();
    riverLayer?.hide();
    pollenLayer?.hide();
    forecastPanel?.hide(); // restores full-width map before the fly is computed
    const bounds = L.latLngBounds(boundsToLeaflet(alert.bounds)).pad(0.3);
    fly(bounds, maxZoom, CUT_FLY_MS);
    alertsLayer.highlight(alert.key);
    if (isNew) alertsLayer.flash(alert.key); // ~10 s white strobe as the camera arrives
    popup.show(alert, isNew);
    dwellUntil = Date.now() + CUT_FLY_MS + dwell;

    // Act two: swap to base velocity partway through the hold on storm-scale
    // warnings. Guarded by key so a pre-empted or expired shot never flips a
    // later, unrelated shot into velocity mode.
    const ev = (alert.props?.event ?? '').toLowerCase();
    if (velocityLayer && VELOCITY_EVENTS.has(ev) && alert.bounds) {
      const [w, s, e, n] = alert.bounds;
      velTimer = setTimeout(() => {
        velTimer = null;
        if (touring?.key !== alert.key) return;
        // Pull the camera out to velocity's native scale before the swap: at the
        // tour's z12.4 the 0.5 km/px raster is ~20× upscaled (mush). Reframing to
        // ~z10.5 matches the display to the data and frames the whole couplet.
        fly(bounds, VELOCITY_MAX_ZOOM, CUT_FLY_MS);
        const site = velocityLayer.show(
          (s + n) / 2,
          (w + e) / 2,
          () => radar?.setHidden(true),
        );
        if (!site) return;
        showChip(`${icon('hurricane')} Storm-Relative Velocity — ${site.id} ${site.name}<span class="sub">green: toward radar · red: away · tight couplet = rotation</span>`);
      }, CUT_FLY_MS + dwell * VELOCITY_AT);
    }
  }

  function goOverview(dwell) {
    resetRadarMode();
    touring = null;
    hideChip(); // clear any lingering detail card (e.g. the velocity key) before the wide shot
    // Nothing on radar: an overview of the bare basemap is dead air. Put the
    // GOES-East GeoColor loop under the (still running) radar loop — daylight
    // only: its night blend is near-black with city lights and read on air as
    // a dead feed, so after dark the temperature field takes the shot.
    const dry = precipScout?.dry();
    const sat = dry && satelliteLayer?.airable('geocolor') ? satelliteLayer.show('geocolor') : null;
    if (sat) {
      outlookLayer.hide(); // full-frame imagery — risk fills bleeding through read as color cast
      outlookHidden = true;
      showChip(`${icon('satellite')} Satellite &amp; Radar<span class="sub">Radar is quiet across the ArkLaTex · GOES-East GeoColor</span>`);
    }
    popup.hide();
    alertsLayer.highlight(null);
    reportsLayer?.highlight(null);
    mcdLayer?.highlight(null);
    tempsLayer?.hide();
    // Dry with no satellite (after dark): the temperature field. Otherwise the
    // ambient categorical outlook.
    overviewShowedTemps = !sat && backdrop();
    if (overviewShowedTemps) showChip(`${icon('hot')} Current Temperatures<span class="sub">Radar is quiet across the ArkLaTex · NWS observations + HRRR model</span>`);
    windLayer?.hide();
    riverLayer?.hide();
    pollenLayer?.hide();
    forecastPanel?.hide();
    fly(regionBounds);
    dwellUntil = Date.now() + FLY_MS + dwell;
  }

  function showChip(html) {
    if (!chipEl) return;
    chipEl.innerHTML = html;
    chipEl.classList.remove('left');
    chipEl.style.display = 'block';
  }

  function hideChip() {
    if (chipEl) chipEl.style.display = 'none';
  }

  function boot() {
    // The director tick is the camera's pulse — if it dies the stream freezes
    // on one shot forever. Critical: the watchdog reloads on silence.
    const beat = track('director', { pollMs: 1000, critical: true });
    dwellUntil = 0;
    setInterval(() => {
      try {
        if (Date.now() >= dwellUntil) advance();
        beat.ok();
      } catch (err) {
        // dwellUntil is still in the past, so next tick retries; the heartbeat
        // is withheld, so a *persistent* throw trips the watchdog reload
        // instead of freezing the camera forever.
        console.error('[director] advance failed:', err);
      }
    }, 1000);
  }

  // Dev: hold one idle stop on air without starting the rotation (main.js ?stop=).
  function air(type) {
    if (type === 'national') nationalFeed?.prepare();
    const step = { type, dwell: 3_600_000 };
    const t = setInterval(() => {
      outlookLayer.peek('day1', 'cat').then(info => { if (info) day1Clear = !(info.worst?.order >= 1); });
      const ready = type === 'national' ? nationalFeed?.get() : tempGrid?.now() && obsFeed?.get().length;
      if (!quiet() || !ready) return;
      clearInterval(t);
      runIdleStep(step);
    }, 500);
  }

  return { onAlerts, boot, refreshIdlePlan, air };
}
