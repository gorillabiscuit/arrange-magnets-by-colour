import { describe, expect, it } from "vitest";
import { colourDistance, colourWord, isNeutral, mainColourOf, oklabFromRgb, rgbFromOklab } from "../src/colour";

describe("colour", () => {
  it("places white at lightness 1 and black at lightness 0, both without hue", () => {
    const white = oklabFromRgb(255, 255, 255);
    const black = oklabFromRgb(0, 0, 0);
    expect(white.lightness).toBeCloseTo(1, 2);
    expect(black.lightness).toBeCloseTo(0, 2);
    expect(isNeutral(white)).toBe(true);
    expect(isNeutral(black)).toBe(true);
  });

  it("survives a round trip to OKLab and back", () => {
    expect(rgbFromOklab(oklabFromRgb(200, 60, 30))).toEqual([200, 60, 30]);
  });

  it("judges two reds to be closer than a red and a blue", () => {
    const red = oklabFromRgb(220, 30, 30);
    const darkRed = oklabFromRgb(170, 20, 20);
    const blue = oklabFromRgb(30, 30, 220);
    expect(colourDistance(red, darkRed)).toBeLessThan(colourDistance(red, blue));
  });

  it("names plain colours the way a person would", () => {
    expect(colourWord(oklabFromRgb(220, 30, 30))).toBe("red");
    expect(colourWord(oklabFromRgb(30, 160, 60))).toBe("green");
    expect(colourWord(oklabFromRgb(30, 60, 220))).toBe("blue");
    expect(colourWord(oklabFromRgb(250, 220, 40))).toBe("yellow");
    expect(colourWord(oklabFromRgb(250, 250, 250))).toBe("white");
    expect(colourWord(oklabFromRgb(20, 20, 20))).toBe("black");
  });

  it("picks the colourful part of a magnet as its main colour, not the white border around it", () => {
    const border = Array.from({ length: 50 }, () => oklabFromRgb(245, 245, 245));
    const picture = Array.from({ length: 50 }, () => oklabFromRgb(30, 60, 220));
    expect(colourWord(mainColourOf([...border, ...picture]))).toBe("blue");
  });
});
