import { describe, expect, it } from "vitest";
import { rectContainsPoint } from "../src/geometry";
import { pointIsInsideOutline, rectsInsideOutlines } from "../src/outline";

// On a 400 x 600 door: an outline drawn around the handle on the left edge, and one around a panel in the middle.
const aroundTheHandle = [{ x: 0, y: 200 }, { x: 48, y: 200 }, { x: 48, y: 400 }, { x: 0, y: 400 }];
const aroundThePanel = [{ x: 120, y: 240 }, { x: 280, y: 240 }, { x: 280, y: 360 }, { x: 120, y: 360 }];

describe("outlines of areas to leave out", () => {
  it("knows which points are inside an outline", () => {
    expect(pointIsInsideOutline({ x: 20, y: 300 }, aroundTheHandle)).toBe(true);
    expect(pointIsInsideOutline({ x: 200, y: 100 }, aroundTheHandle)).toBe(false);
  });

  it("blocks exactly what each outline encloses, for several outlines at once", () => {
    expect(rectsInsideOutlines([aroundTheHandle, aroundThePanel], 400, 600, 8)).toEqual([
      { x: 120, y: 240, width: 160, height: 120 },
      { x: 0, y: 200, width: 48, height: 200 },
    ]);
  });

  it("blocks nothing when there are no outlines", () => {
    expect(rectsInsideOutlines([], 400, 600, 8)).toEqual([]);
  });

  it("covers every point inside a slanted outline and no point outside it", () => {
    const slanted = [{ x: 30, y: 10 }, { x: 390, y: 40 }, { x: 350, y: 580 }, { x: 10, y: 560 }, { x: 80, y: 300 }];
    const blocked = rectsInsideOutlines([slanted], 400, 600, 8);
    for (let y = 4; y < 600; y += 8) {
      for (let x = 4; x < 400; x += 8) {
        const point = { x, y };
        expect(blocked.some((rect) => rectContainsPoint(rect, point))).toBe(pointIsInsideOutline(point, slanted));
      }
    }
  });
});
