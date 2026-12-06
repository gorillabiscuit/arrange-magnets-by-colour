import { Oklab } from "./colour";
import { Point } from "./geometry";

export interface PlacedColour {
  centre: Point;
  colour: Oklab;
}

/**
 * The smooth colour gradient that a layout amounts to: the colour at every point of the door
 * is a blend of the magnets' colours, with nearer magnets counting for much more. Returned as
 * a coarse grid of `columns` x `rows` colours, row by row, covering the whole door.
 */
export function gradientFromPlacedMagnets(
  placed: PlacedColour[],
  doorWidth: number,
  doorHeight: number,
  columns: number,
  rows: number,
): Oklab[] {
  if (placed.length === 0) throw new Error("A gradient needs at least one placed magnet.");
  // Added to every distance so that a point right on a magnet does not divide by zero.
  const softening = (Math.max(doorWidth, doorHeight) * 0.03) ** 2;
  const grid: Oklab[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = ((column + 0.5) / columns) * doorWidth;
      const y = ((row + 0.5) / rows) * doorHeight;
      let totalWeight = 0;
      const blend = { lightness: 0, a: 0, b: 0 };
      for (const { centre, colour } of placed) {
        const distanceSquared = (centre.x - x) ** 2 + (centre.y - y) ** 2 + softening;
        const weight = 1 / (distanceSquared * distanceSquared);
        totalWeight += weight;
        blend.lightness += colour.lightness * weight;
        blend.a += colour.a * weight;
        blend.b += colour.b * weight;
      }
      grid.push({ lightness: blend.lightness / totalWeight, a: blend.a / totalWeight, b: blend.b / totalWeight });
    }
  }
  return grid;
}
