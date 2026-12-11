// Regional summary of one SPC outlook file: only tiers whose polygons touch
// the ArkLaTex hull count — a High risk over Kansas is not our headline.
// Hatched CIG (higher-intensity) areas don't rank; they set a flag. Shared by
// the map's outlook layer (idle-tour chip, regional outlook card) and the
// YouTube thumbnail script.
import { HAZARD_MAPS, normalizeLabel } from './map-colors.js';
import { geometriesIntersect } from './geometry.js';

export function summarizeOutlook(data, hazard, hull) {
  const colorMap = HAZARD_MAPS[hazard] ?? {};
  const local = new Map(); // normalized label → entry, tiers over the region
  let sig = false;
  for (const f of data?.features ?? []) {
    const key = normalizeLabel(f);
    const entry = colorMap[key];
    if (!entry || !f.geometry) continue;
    if (!geometriesIntersect(f.geometry, hull)) continue;
    if (entry.isHatch) { sig = true; continue; }
    local.set(key, entry);
  }
  const rank = ([k, e]) => e.order ?? parseInt(k, 10);
  const tiers = [...local.entries()].sort((a, b) => rank(a) - rank(b));
  const worst = tiers.length ? tiers[tiers.length - 1][1] : null;
  // Every feature (even the quiet-day placeholder) carries the same stamps.
  const p = data?.features?.[0]?.properties ?? {};
  return {
    worst: worst ? { label: worst.label, color: worst.fill, order: worst.order, prob: parseInt(tiers[tiers.length - 1][0], 10) || null } : null,
    sig,
    legend: tiers.map(([, e]) => ({ label: e.label, color: e.fill })),
    valid: stamp(p.VALID_ISO, p.VALID),
    expire: stamp(p.EXPIRE_ISO, p.EXPIRE),
    issued: stamp(p.ISSUE_ISO, p.ISSUE),
  };
}

// Older files carry only the compact UTC stamp ("202412281630").
function stamp(iso, compact) {
  if (iso) return iso;
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(compact ?? '');
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z` : null;
}
