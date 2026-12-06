import { colourDistance, mainColourOf, Oklab, oklabFromRgb } from "./colour";
import { Rect } from "./geometry";

/**
 * How the live guide sees what happens on the door, using two standard computer-vision methods:
 *
 * - Template matching with normalised cross-correlation (as in OpenCV's TM_CCOEFF_NORMED) to
 *   answer "is this magnet's picture still at this spot?" and "where exactly is it now?". The
 *   measure ignores overall brightness, so the camera adjusting its exposure does not fool it.
 * - Frame differencing against the last still picture of the door to find where something
 *   changed, so the slow template search only runs there.
 *
 * Neither depends on what colour the door is, which is what failed on a densely covered door.
 */

/** A picture reduced to brightness only (0 to 255 per pixel), which is what the matching works on. */
export interface GreyPicture {
  width: number;
  height: number;
  brightness: Float32Array;
}

export function greyPictureFrom(picture: ImageData): GreyPicture {
  const brightness = new Float32Array(picture.width * picture.height);
  for (let i = 0; i < brightness.length; i++) {
    brightness[i] = 0.299 * picture.data[i * 4] + 0.587 * picture.data[i * 4 + 1] + 0.114 * picture.data[i * 4 + 2];
  }
  return { width: picture.width, height: picture.height, brightness };
}

/** What a magnet looks like, taken once from the scan picture. */
export interface MagnetAppearance {
  width: number;
  height: number;
  /** Brightness of each pixel minus the average, row by row. */
  centredBrightness: Float32Array;
  /** Square root of the sum of squares of centredBrightness: how much detail the picture has. */
  detail: number;
  /** The magnet's main colour, used when the magnet is one plain colour and has too little detail to match on. */
  mainColour: Oklab;
}

/** Two colours closer than this (in OKLab) count as the same colour for a plain magnet. */
const SAME_COLOUR_DISTANCE = 0.08;

/** Below this much detail per pixel (in brightness steps out of 255) a magnet counts as plain. */
const PLAIN_MAGNET_DETAIL_PER_PIXEL = 6;

export function appearanceOf(picture: ImageData, box: Rect): MagnetAppearance {
  const left = Math.round(box.x);
  const top = Math.round(box.y);
  const width = Math.max(1, Math.round(box.width));
  const height = Math.max(1, Math.round(box.height));
  const values = new Float32Array(width * height);
  const colours: Oklab[] = [];
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const x = Math.min(picture.width - 1, Math.max(0, left + column));
      const y = Math.min(picture.height - 1, Math.max(0, top + row));
      const offset = (y * picture.width + x) * 4;
      const [red, green, blue] = [picture.data[offset], picture.data[offset + 1], picture.data[offset + 2]];
      values[row * width + column] = 0.299 * red + 0.587 * green + 0.114 * blue;
      if ((row + column) % 2 === 0) colours.push(oklabFromRgb(red, green, blue));
    }
  }
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  let sumOfSquares = 0;
  for (let i = 0; i < values.length; i++) {
    values[i] -= average;
    sumOfSquares += values[i] * values[i];
  }
  return { width, height, centredBrightness: values, detail: Math.sqrt(sumOfSquares), mainColour: mainColourOf(colours) };
}

/**
 * How much the picture at (left, top) looks like the magnet, from about 0 (nothing alike) to 1
 * (the same). For a magnet with detail this is the normalised cross-correlation of brightness;
 * for a plain magnet it is the share of pixels that have its colour.
 */
export function likenessAt(appearance: MagnetAppearance, grey: GreyPicture, colourPicture: ImageData, left: number, top: number): number {
  const { width, height } = appearance;
  if (left < 0 || top < 0 || left + width > grey.width || top + height > grey.height) return 0;
  const isPlain = appearance.detail / Math.sqrt(width * height) < PLAIN_MAGNET_DETAIL_PER_PIXEL;
  if (isPlain) {
    // The share of the spot's pixels that have the magnet's colour. It only reaches 1 when the
    // spot lies exactly on the magnet, so the search still finds its precise position.
    let matching = 0;
    let looked = 0;
    for (let row = 0; row < height; row += 2) {
      for (let column = 0; column < width; column += 2) {
        const offset = ((top + row) * grey.width + left + column) * 4;
        const colour = oklabFromRgb(colourPicture.data[offset], colourPicture.data[offset + 1], colourPicture.data[offset + 2]);
        if (colourDistance(colour, appearance.mainColour) < SAME_COLOUR_DISTANCE) matching++;
        looked++;
      }
    }
    return matching / looked;
  }
  let sum = 0;
  for (let row = 0; row < height; row++) {
    const start = (top + row) * grey.width + left;
    for (let column = 0; column < width; column++) sum += grey.brightness[start + column];
  }
  const average = sum / (width * height);
  let crossProduct = 0;
  let sumOfSquares = 0;
  for (let row = 0; row < height; row++) {
    const start = (top + row) * grey.width + left;
    for (let column = 0; column < width; column++) {
      const centred = grey.brightness[start + column] - average;
      crossProduct += centred * appearance.centredBrightness[row * width + column];
      sumOfSquares += centred * centred;
    }
  }
  if (sumOfSquares === 0) return 0;
  return Math.max(0, crossProduct / (appearance.detail * Math.sqrt(sumOfSquares)));
}

/** The best likeness found when the magnet's picture is laid at every position within a search area. */
export function bestMatchWithin(
  appearance: MagnetAppearance,
  grey: GreyPicture,
  colourPicture: ImageData,
  searchArea: Rect,
): { box: Rect; likeness: number } | null {
  const firstLeft = Math.max(0, Math.floor(searchArea.x));
  const firstTop = Math.max(0, Math.floor(searchArea.y));
  const lastLeft = Math.min(grey.width - appearance.width, Math.ceil(searchArea.x + searchArea.width - appearance.width));
  const lastTop = Math.min(grey.height - appearance.height, Math.ceil(searchArea.y + searchArea.height - appearance.height));
  if (lastLeft < firstLeft || lastTop < firstTop) return null;
  // Every second position first, then every position around the best one: four times faster, same answer.
  let best = { left: firstLeft, top: firstTop, likeness: -1 };
  for (let top = firstTop; top <= lastTop; top += 2) {
    for (let left = firstLeft; left <= lastLeft; left += 2) {
      const likeness = likenessAt(appearance, grey, colourPicture, left, top);
      if (likeness > best.likeness) best = { left, top, likeness };
    }
  }
  const roughBest = best;
  for (let top = roughBest.top - 1; top <= roughBest.top + 1; top++) {
    for (let left = roughBest.left - 1; left <= roughBest.left + 1; left++) {
      if (left < firstLeft || top < firstTop || left > lastLeft || top > lastTop) continue;
      const likeness = likenessAt(appearance, grey, colourPicture, left, top);
      if (likeness > best.likeness) best = { left, top, likeness };
    }
  }
  return { box: { x: best.left, y: best.top, width: appearance.width, height: appearance.height }, likeness: best.likeness };
}

/** A brightness difference larger than this (out of 255), after allowing for exposure changes, counts as a change. */
const CHANGED_BRIGHTNESS_STEP = 28;

/**
 * The areas where the door looks different from the still picture taken earlier, as boxes.
 * The overall brightness of the two is evened out first, because the camera keeps adjusting its
 * exposure. Areas in `leaveOut` (the hands, the blocked areas) are not looked at.
 */
export function changedAreas(stillPicture: GreyPicture, now: GreyPicture, leaveOut: Rect[], smallestAreaInPixels: number): Rect[] {
  const { width, height } = now;
  if (stillPicture.width !== width || stillPicture.height !== height) throw new Error("The two door pictures are not the same size.");
  const isLeftOut = new Uint8Array(width * height);
  for (const rect of leaveOut) {
    const left = Math.max(0, Math.floor(rect.x));
    const right = Math.min(width, Math.ceil(rect.x + rect.width));
    for (let y = Math.max(0, Math.floor(rect.y)); y < Math.min(height, Math.ceil(rect.y + rect.height)); y++) {
      isLeftOut.fill(1, y * width + left, y * width + Math.max(left, right));
    }
  }
  let stillSum = 0;
  let nowSum = 0;
  for (let i = 0; i < isLeftOut.length; i++) {
    if (isLeftOut[i]) continue;
    stillSum += stillPicture.brightness[i];
    nowSum += now.brightness[i];
  }
  const exposureCorrection = nowSum > 0 ? stillSum / nowSum : 1;
  const changed = new Uint8Array(width * height);
  for (let i = 0; i < changed.length; i++) {
    if (!isLeftOut[i] && Math.abs(now.brightness[i] * exposureCorrection - stillPicture.brightness[i]) > CHANGED_BRIGHTNESS_STEP) changed[i] = 1;
  }
  return boxesAroundConnectedPixels(changed, width, height, smallestAreaInPixels);
}

/** Groups neighbouring marked pixels (within two pixels of each other) and returns a box around each group big enough to matter. */
function boxesAroundConnectedPixels(marked: Uint8Array, width: number, height: number, smallestAreaInPixels: number): Rect[] {
  const visited = new Uint8Array(width * height);
  const boxes: Rect[] = [];
  const stack: number[] = [];
  for (let start = 0; start < marked.length; start++) {
    if (!marked[start] || visited[start]) continue;
    let minX = width, maxX = 0, minY = height, maxY = 0, count = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const index = stack.pop()!;
      const x = index % width;
      const y = (index - x) / width;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      // Looking two pixels out joins the speckled pixels of one changed area, such as a magnet with bits like the door.
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const neighbour = ny * width + nx;
          if (marked[neighbour] && !visited[neighbour]) {
            visited[neighbour] = 1;
            stack.push(neighbour);
          }
        }
      }
    }
    if (count >= smallestAreaInPixels) boxes.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
  }
  return boxes;
}

