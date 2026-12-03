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
  return {
    worst: worst ? { label: worst.label, color: worst.fill, order: worst.order } : null,
    sig,
    legend: tiers.map(([, e]) => ({ label: e.label, color: e.fill })),
  };
}
