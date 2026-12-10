// Sunrise/sunset via the standard NOAA "sunrise equation" (Wikipedia
// formulation, ±2 min — plenty for a ticker almanac line). No API, no deps.
const rad = Math.PI / 180;
const DAY_MS = 86_400_000;
const J2000 = Date.UTC(2000, 0, 1, 12); // epoch: 2000-01-01 12:00 UTC

export function sunTimes(date, lat, lon) {
  const n = Math.round((date.getTime() - J2000) / DAY_MS);
  const jStar = n - lon / 360; // mean solar noon, days since epoch
  const M = (357.5291 + 0.98560028 * jStar) % 360; // solar mean anomaly
  const C =
    1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 180 + 102.9372) % 360; // ecliptic longitude
  const jTransit = jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const sinDec = Math.sin(L * rad) * Math.sin(23.4397 * rad);
  const cosDec = Math.cos(Math.asin(sinDec));
  // -0.833°: refraction + solar disc radius
  const cosH =
    (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * sinDec) / (Math.cos(lat * rad) * cosDec);
  if (cosH < -1 || cosH > 1) return { sunrise: null, sunset: null }; // polar day/night
  const h = Math.acos(cosH) / rad / 360; // half day length, in days
  return {
    sunrise: new Date(J2000 + (jTransit - h) * DAY_MS),
    sunset: new Date(J2000 + (jTransit + h) * DAY_MS),
  };
}

// Today's sun plus the day-length change since yesterday — the "we're
// gaining/losing X a day" read for the Sun & Daylight page. `deltaMs` is
// today's daylight minus yesterday's (positive = gaining, ~0 near a solstice),
// or null when either day has no sunrise/sunset (never in the ArkLaTex).
export function sunInfo(date, lat, lon) {
  const today = sunTimes(date, lat, lon);
  if (!today.sunrise || !today.sunset) return null;
  const lengthMs = today.sunset - today.sunrise;
  const yest = sunTimes(new Date(date.getTime() - DAY_MS), lat, lon);
  const deltaMs = yest.sunrise && yest.sunset ? lengthMs - (yest.sunset - yest.sunrise) : null;
  return { ...today, lengthMs, deltaMs };
}

// Solar elevation in degrees above the horizon (Astronomical Almanac
// low-precision series, ~0.1° — no refraction).
export function sunElevation(date, lat, lon) {
  const n = (date.getTime() - J2000) / DAY_MS;
  const g = (357.528 + 0.9856003 * n) * rad;
  const lam = (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 4e-7 * n) * rad;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const gmst = (18.697374558 + 24.06570982441908 * n) * 15 * rad;
  const ha = gmst + lon * rad - ra;
  const la = lat * rad;
  return Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha)) / rad;
}
