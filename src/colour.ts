import { Rect } from "./geometry";

/** A colour in OKLab: a space where the distance between two colours matches how different they look. */
export interface Oklab {
  lightness: number; // 0 (black) to 1 (white)
  a: number; // green (-) to red (+)
  b: number; // blue (-) to yellow (+)
}

function srgbChannelToLinear(value0to255: number): number {
  const c = value0to255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const LINEAR_LOOKUP = Float32Array.from({ length: 256 }, (_, i) => srgbChannelToLinear(i));

export function oklabFromRgb(red: number, green: number, blue: number): Oklab {
  const r = LINEAR_LOOKUP[red];
  const g = LINEAR_LOOKUP[green];
  const b = LINEAR_LOOKUP[blue];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    lightness: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

export function rgbFromOklab(colour: Oklab): [number, number, number] {
  const l = Math.pow(colour.lightness + 0.3963377774 * colour.a + 0.2158037573 * colour.b, 3);
  const m = Math.pow(colour.lightness - 0.1055613458 * colour.a - 0.0638541728 * colour.b, 3);
  const s = Math.pow(colour.lightness - 0.0894841775 * colour.a - 1.291485548 * colour.b, 3);
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((c) => {
    const clamped = Math.min(1, Math.max(0, c));
    const srgb = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
    return Math.round(srgb * 255);
  }) as [number, number, number];
}

export function colourDistance(first: Oklab, second: Oklab): number {
  return Math.hypot(first.lightness - second.lightness, first.a - second.a, first.b - second.b);
}

/** How colourful it is: 0 for grey, about 0.3 for the most vivid colours. */
export function chromaOf(colour: Oklab): number {
  return Math.hypot(colour.a, colour.b);
}

/** Hue as an angle in degrees, 0 to 360. Roughly: 30 red, 70 orange, 100 yellow, 140 green, 250 blue, 320 purple. */
export function hueDegreesOf(colour: Oklab): number {
  const degrees = (Math.atan2(colour.b, colour.a) * 180) / Math.PI;
  return (degrees + 360) % 360;
}

/** Below this chroma a colour reads as white, grey or black rather than as a hue. */
export const NEUTRAL_CHROMA_LIMIT = 0.04;

export function isNeutral(colour: Oklab): boolean {
  return chromaOf(colour) < NEUTRAL_CHROMA_LIMIT;
}

/** A plain English colour word, used to describe a magnet aloud when it has no better name. */
export function colourWord(colour: Oklab): string {
  if (isNeutral(colour)) {
    if (colour.lightness > 0.85) return "white";
    if (colour.lightness < 0.35) return "black";
    return "grey";
  }
  const hue = hueDegreesOf(colour);
  if (hue < 15 || hue >= 345) return "pink";
  if (hue < 45) return colour.lightness < 0.45 ? "brown" : "red";
  if (hue < 80) return colour.lightness < 0.55 ? "brown" : "orange";
  if (hue < 115) return "yellow";
  if (hue < 165) return "green";
  if (hue < 215) return "turquoise";
  if (hue < 275) return "blue";
  if (hue < 320) return "purple";
  return "pink";
}

/**
 * The one colour that best stands for a magnet. Magnets are usually several colours, and the
 * plain average of those is mud, so the pixels are grouped into three clusters and the
 * cluster that is both large and colourful wins.
 */
export function mainColourOf(pixels: Oklab[]): Oklab {
  if (pixels.length === 0) throw new Error("mainColourOf was given no pixels");
  const clusterCount = Math.min(3, pixels.length);
  const sortedByLightness = [...pixels].sort((p, q) => p.lightness - q.lightness);
  let centres: Oklab[] = Array.from({ length: clusterCount }, (_, i) => {
    return sortedByLightness[Math.floor(((i + 0.5) * pixels.length) / clusterCount)];
  });
  let memberCounts = new Array<number>(clusterCount).fill(0);
  for (let iteration = 0; iteration < 8; iteration++) {
    const sums = centres.map(() => ({ lightness: 0, a: 0, b: 0 }));
    memberCounts = new Array<number>(clusterCount).fill(0);
    for (const pixel of pixels) {
      let nearest = 0;
      for (let c = 1; c < clusterCount; c++) {
        if (colourDistance(pixel, centres[c]) < colourDistance(pixel, centres[nearest])) nearest = c;
      }
      sums[nearest].lightness += pixel.lightness;
      sums[nearest].a += pixel.a;
      sums[nearest].b += pixel.b;
      memberCounts[nearest]++;
    }
    centres = centres.map((centre, c) =>
      memberCounts[c] === 0
        ? centre
        : { lightness: sums[c].lightness / memberCounts[c], a: sums[c].a / memberCounts[c], b: sums[c].b / memberCounts[c] },
    );
  }
  let best = 0;
  let bestScore = -1;
  for (let c = 0; c < clusterCount; c++) {
    const score = (memberCounts[c] / pixels.length) * (chromaOf(centres[c]) + 0.05);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return centres[best];
}

/** The OKLab colours of the pixels inside a rectangle, row by row. */
export function coloursInsideRect(doorPicture: ImageData, rect: Rect): Oklab[] {
  const left = Math.max(0, Math.floor(rect.x));
  const right = Math.min(doorPicture.width, Math.ceil(rect.x + rect.width));
  const top = Math.max(0, Math.floor(rect.y));
  const bottom = Math.min(doorPicture.height, Math.ceil(rect.y + rect.height));
  const colours: Oklab[] = [];
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const offset = (y * doorPicture.width + x) * 4;
      colours.push(oklabFromRgb(doorPicture.data[offset], doorPicture.data[offset + 1], doorPicture.data[offset + 2]));
    }
  }
  return colours;
}
