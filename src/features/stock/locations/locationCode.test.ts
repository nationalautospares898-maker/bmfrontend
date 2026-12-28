import { describe, expect, it } from 'vitest';

import { formatLocationCode, formatShelfLabel, isDefaultRackName } from './locationCode';

describe('isDefaultRackName', () => {
  it('matches only the server-assigned Rack N label matching sequence_no', () => {
    expect(isDefaultRackName('Rack 1', 1)).toBe(true);
    expect(isDefaultRackName('rack 3', 3)).toBe(true);
    expect(isDefaultRackName('A', 1)).toBe(false);
    expect(isDefaultRackName('AS', 2)).toBe(false);
    expect(isDefaultRackName('Rack 2', 1)).toBe(false);
  });
});

describe('formatLocationCode', () => {
  it('keeps default G#R#S# format when rack keeps its default name', () => {
    expect(formatLocationCode(1, 'Rack 1', 1, 3)).toBe('G1R1S3');
    expect(formatLocationCode(2, 'rack 3', 3, 1)).toBe('G2R3S1');
  });

  it('uses the renamed rack name instead of R#', () => {
    expect(formatLocationCode(1, 'A', 1, 3)).toBe('G1A3');
    expect(formatLocationCode(1, 'AS', 2, 4)).toBe('G1AS4');
    expect(formatLocationCode(1, 'B', 2, 4)).toBe('G1B4');
    expect(formatLocationCode(1, 'C', 1, 3)).toBe('G1C3');
  });

  it('collapses extra whitespace in custom rack names', () => {
    expect(formatLocationCode(1, '  Filter   Row ', 3, 2)).toBe('G1Filter Row2');
  });
});

describe('formatShelfLabel', () => {
  it('keeps default shelf names for un-renamed racks', () => {
    expect(formatShelfLabel('Rack 1', 1, 'R1S1', 1)).toBe('R1S1');
    expect(formatShelfLabel('Rack 1', 1, 'R1S2', 2)).toBe('R1S2');
    expect(formatShelfLabel('Rack 3', 3, 'R3S1', 1)).toBe('R3S1');
  });

  it('uses the renamed rack name plus shelf sequence number for default shelf names', () => {
    expect(formatShelfLabel('A', 1, 'R1S1', 1)).toBe('A1');
    expect(formatShelfLabel('A', 1, 'R1S2', 2)).toBe('A2');
    expect(formatShelfLabel('A', 1, 'R1S3', 3)).toBe('A3');
    expect(formatShelfLabel('AS', 2, 'R2S1', 1)).toBe('AS1');
    expect(formatShelfLabel('AS', 2, 'R2S4', 4)).toBe('AS4');
  });

  it('preserves a shelf that was explicitly given its own custom name', () => {
    expect(formatShelfLabel('A', 1, 'Top Bin', 1)).toBe('Top Bin');
    expect(formatShelfLabel('Rack 1', 1, 'Top Bin', 1)).toBe('Top Bin');
  });
});
