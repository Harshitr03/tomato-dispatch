import { expect, it } from 'vitest';
import { detourMetres } from '../src/common/batching.js';

const KITCHEN = { lat: 12.97, lng: 77.59 };
const at = (north: number, east = 0) => ({ lat: KITCHEN.lat + north / 111_195, lng: KITCHEN.lng + east / 108_357 });

it.each([
  ['on the way to the other', at(1_000), at(3_000), 0],
  ['at the same place', at(2_000), at(2_000), 0],
  ['in opposite directions', at(1_000), at(-3_000), 2_000],
  ['a side street apart', at(3_000), at(3_000, 400), 370],
])('measures the extra distance for drop-offs %s', (_name, a, b, expected) => {
  expect(detourMetres(KITCHEN, a, b)).toBeCloseTo(expected, -2);
  expect(detourMetres(KITCHEN, b, a)).toBeCloseTo(detourMetres(KITCHEN, a, b), 6);
});
