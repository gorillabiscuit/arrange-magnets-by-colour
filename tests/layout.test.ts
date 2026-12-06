import { describe, expect, it } from "vitest";
import { colourDistance, oklabFromRgb } from "../src/colour";
import { distanceBetween, Rect, rectCentre, rectsOverlap } from "../src/geometry";
import { arrangeMagnets, LAYOUT_STYLES, MagnetToArrange, placeInLine } from "../src/layout";

/** A repeatable stream of numbers between 0 and 1, so the test uses the same "random" magnets every run. */
function repeatableRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function mixedMagnets(count: number, seed: number): MagnetToArrange[] {
  const random = repeatableRandom(seed);
  return Array.from({ length: count }, (_, i) => ({
    id: `magnet-${i}`,
    colour: oklabFromRgb(Math.floor(random() * 256), Math.floor(random() * 256), Math.floor(random() * 256)),
    width: 20 + Math.floor(random() * 50),
    height: 20 + Math.floor(random() * 50),
  }));
}

/** Average colour difference between each magnet and the magnet placed nearest to it. */
function averageColourDifferenceToNearestNeighbour(magnets: MagnetToArrange[], places: Map<string, Rect>): number {
  let total = 0;
  for (const magnet of magnets) {
    let nearest: MagnetToArrange | null = null;
    for (const other of magnets) {
      if (other.id === magnet.id) continue;
      const distance = distanceBetween(rectCentre(places.get(magnet.id)!), rectCentre(places.get(other.id)!));
      if (!nearest || distance < distanceBetween(rectCentre(places.get(magnet.id)!), rectCentre(places.get(nearest.id)!))) nearest = other;
    }
    total += colourDistance(magnet.colour, nearest!.colour);
  }
  return total / magnets.length;
}

const DOOR_WIDTH = 640, DOOR_HEIGHT = 900, GAP = 8;

describe.each(LAYOUT_STYLES.map((entry) => entry.style))("layout %s", (style) => {
  describe.each([[12, 1], [40, 2], [70, 3]])("with %i magnets of mixed sizes", (count, seed) => {
    const magnets = mixedMagnets(count, seed);
    const places = arrangeMagnets(magnets, DOOR_WIDTH, DOOR_HEIGHT, style, GAP);

    it("gives every magnet a place of its own size, fully inside the marked area", () => {
      for (const magnet of magnets) {
        const place = places.get(magnet.id)!;
        expect(place.width).toBe(magnet.width);
        expect(place.height).toBe(magnet.height);
        expect(place.x).toBeGreaterThanOrEqual(0);
        expect(place.y).toBeGreaterThanOrEqual(0);
        expect(place.x + place.width).toBeLessThanOrEqual(DOOR_WIDTH);
        expect(place.y + place.height).toBeLessThanOrEqual(DOOR_HEIGHT);
      }
    });

    it("lets no two magnets touch", () => {
      for (let i = 0; i < magnets.length; i++) {
        for (let j = i + 1; j < magnets.length; j++) {
          expect(rectsOverlap(places.get(magnets[i].id)!, places.get(magnets[j].id)!)).toBe(false);
        }
      }
    });

    it("puts similar colours next to each other, clearly better than a jumbled arrangement", () => {
      // The jumbled arrangement: the same places, but each magnet's colour handed to another magnet.
      const jumbled = magnets.map((magnet, i) => ({ ...magnet, colour: magnets[(i * 7 + 3) % magnets.length].colour }));
      expect(averageColourDifferenceToNearestNeighbour(magnets, places)).toBeLessThan(
        0.8 * averageColourDifferenceToNearestNeighbour(jumbled, places),
      );
    });
  });

  it("refuses, with an explanation, when the magnets cannot fit", () => {
    expect(() => arrangeMagnets(mixedMagnets(70, 4), 200, 200, style, GAP)).toThrow(/do not fit/);
  });
});

describe.each(LAYOUT_STYLES.map((entry) => entry.style))("layout %s around blocked areas", (style) => {
  // A handle strip down the left edge and a panel in the middle of the door.
  const handle = { x: 0, y: 200, width: 50, height: 500 };
  const panel = { x: 220, y: 380, width: 200, height: 140 };
  const magnets = mixedMagnets(40, 5);
  const places = arrangeMagnets(magnets, DOOR_WIDTH, DOOR_HEIGHT, style, GAP, [handle, panel]);

  it("puts no magnet on a blocked area, on another magnet, or off the door", () => {
    for (let i = 0; i < magnets.length; i++) {
      const place = places.get(magnets[i].id)!;
      expect(rectsOverlap(place, handle)).toBe(false);
      expect(rectsOverlap(place, panel)).toBe(false);
      expect(place.x).toBeGreaterThanOrEqual(0);
      expect(place.y).toBeGreaterThanOrEqual(0);
      expect(place.x + place.width).toBeLessThanOrEqual(DOOR_WIDTH);
      expect(place.y + place.height).toBeLessThanOrEqual(DOOR_HEIGHT);
      for (let j = i + 1; j < magnets.length; j++) expect(rectsOverlap(place, places.get(magnets[j].id)!)).toBe(false);
    }
  });
});

describe("a real, densely covered fridge door", async () => {
  const { doorWidth, doorHeight, magnetSizes } = (await import("./real_fridge_magnet_sizes.json")).default;
  const random = repeatableRandom(7);
  const magnets: MagnetToArrange[] = magnetSizes.map(([width, height]: number[], i: number) => ({
    id: `magnet-${i}`,
    colour: oklabFromRgb(Math.floor(random() * 256), Math.floor(random() * 256), Math.floor(random() * 256)),
    width,
    height,
  }));
  // Roughly where the handle and the non-magnetic panel are on that door.
  const handle = { x: doorWidth - 26, y: 390, width: 26, height: 220 };
  const panel = { x: 144, y: 140, width: 88, height: 40 };

  it.each(LAYOUT_STYLES.map((entry) => entry.style))("fits all 85 magnets in the %s layout, clear of each other and of the blocked areas", (style) => {
    const places = arrangeMagnets(magnets, doorWidth, doorHeight, style, 8, [handle, panel]);
    expect(places.size).toBe(magnets.length);
    const rects = [...places.values()];
    rects.forEach((rect, i) => {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(doorWidth + 1e-9);
      expect(rect.y + rect.height).toBeLessThanOrEqual(doorHeight + 1e-9);
      expect(rectsOverlap(rect, handle)).toBe(false);
      expect(rectsOverlap(rect, panel)).toBe(false);
      for (let j = i + 1; j < rects.length; j++) expect(rectsOverlap(rect, rects[j])).toBe(false);
    });
    const jumbled = magnets.map((magnet, i) => ({ ...magnet, colour: magnets[(i * 7 + 3) % magnets.length].colour }));
    expect(averageColourDifferenceToNearestNeighbour(magnets, places)).toBeLessThan(0.8 * averageColourDifferenceToNearestNeighbour(jumbled, places));
  });
});

describe("placing things in a line", () => {
  it("puts each where it wishes when there is room", () => {
    expect(placeInLine([10, 10], [5, 50], 0, 100, 2)).toEqual([5, 50]);
  });

  it("pushes neighbours apart, keeps their order and stays inside the ends", () => {
    expect(placeInLine([10, 10, 10], [40, 40, 95], 0, 100, 2)).toEqual([40, 52, 90]);
  });

  it("says when they do not fit", () => {
    expect(placeInLine([60, 60], [0, 0], 0, 100, 2)).toBeNull();
  });
});
