import { describe, expect, it } from "vitest";
import { colourDistance, oklabFromRgb } from "../src/colour";
import { gradientFromPlacedMagnets } from "../src/gradient_preview";

describe("the smooth gradient picture", () => {
  const red = oklabFromRgb(210, 40, 40);
  const blue = oklabFromRgb(40, 60, 200);
  // A red magnet at the far left and a blue one at the far right of a 100 x 10 door, drawn as 10 cells in a row.
  const grid = gradientFromPlacedMagnets([{ centre: { x: 5, y: 5 }, colour: red }, { centre: { x: 95, y: 5 }, colour: blue }], 100, 10, 10, 1);

  it("shows each magnet's own colour where that magnet sits", () => {
    expect(colourDistance(grid[0], red)).toBeLessThan(0.01);
    expect(colourDistance(grid[9], blue)).toBeLessThan(0.01);
  });

  it("moves steadily from one colour to the other in between", () => {
    for (let cell = 1; cell < 10; cell++) {
      expect(colourDistance(grid[cell], blue)).toBeLessThan(colourDistance(grid[cell - 1], blue));
    }
  });
});
