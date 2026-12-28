/** True when a rack still carries its server-assigned default name (`Rack 1`, `Rack 2`, …). */
export function isDefaultRackName(rackName: string, rackSeq: number): boolean {
  const cleanRack = rackName.trim().replace(/\s+/g, ' ');
  const m = /^rack\s+(\d+)$/i.exec(cleanRack);
  return Boolean(m && String(rackSeq) === m[1]);
}

/** Mirrors backend `format_location_code`: uses renamed rack name (e.g. `G1A3`). */
export function formatLocationCode(
  godamSeq: number,
  rackName: string,
  rackSeq: number,
  shelfSeq: number,
): string {
  const cleanRack = rackName.trim().replace(/\s+/g, ' ');
  if (isDefaultRackName(cleanRack, rackSeq)) {
    return `G${godamSeq}R${rackSeq}S${shelfSeq}`;
  }
  return `G${godamSeq}${cleanRack || `R${rackSeq}`}${shelfSeq}`;
}

/**
 * Display label for a shelf inside Inventory:
 * - Default rack (`Rack 1`) keeps the shelf's own name (`R1S1`, `R1S2`, …).
 * - Renamed rack (`A`, `AS`) replaces default `R{rackSeq}S{shelfSeq}` with `{rackName}{shelfSeq}` (`A1`, `AS4`).
 * - A shelf that was manually given its own custom name keeps that custom name.
 */
export function formatShelfLabel(
  rackName: string,
  rackSeq: number,
  shelfName: string,
  shelfSeq: number,
): string {
  const cleanRack = rackName.trim().replace(/\s+/g, ' ');
  if (isDefaultRackName(cleanRack, rackSeq)) {
    return shelfName;
  }
  const isDefaultShelf = new RegExp(`^R${rackSeq}S${shelfSeq}$`, 'i').test(
    shelfName.trim(),
  );
  if (!isDefaultShelf) {
    return shelfName;
  }
  return `${cleanRack || `R${rackSeq}`}${shelfSeq}`;
}
