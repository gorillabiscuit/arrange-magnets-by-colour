import { chromaOf, hueDegreesOf, isNeutral, Oklab } from "./colour";
import { Point, Rect } from "./geometry";

export interface MagnetToArrange {
  id: string;
  /** How the magnet is called, for messages to the user. */
  name?: string;
  colour: Oklab;
  width: number;
  height: number;
}

export type LayoutStyle = "colour_wheel" | "diagonal_rainbow" | "light_to_dark";

export const LAYOUT_STYLES: { style: LayoutStyle; title: string; description: string }[] = [
  { style: "colour_wheel", title: "Colour wheel", description: "Colours around the outside, whites, greys and blacks in the middle." },
  { style: "diagonal_rainbow", title: "Diagonal rainbow", description: "A rainbow from the top-left corner to the bottom-right corner." },
  { style: "light_to_dark", title: "Light to dark", description: "Rainbow from left to right, lightest at the top, darkest at the bottom." },
];

/** If the magnets do not fit with the gap asked for, these smaller shares of it are tried in turn. */
const GAP_SHARES_TO_TRY = [1, 0.75, 0.5, 0.25];

/**
 * Gives every magnet a place on the door so that colours flow smoothly and no two magnets
 * touch. Returns the rectangle each magnet should end up in, keyed by magnet id.
 *
 * The magnets are packed in rows (the "shelf packing" method for boxes of mixed sizes): each
 * magnet first gets a wished spot from its colour, rows are filled in order of wished height
 * and each row in order of wished position across. This keeps the gradient while packing
 * tightly enough for a door that is half covered in magnets.
 */
export function arrangeMagnets(
  magnets: MagnetToArrange[],
  doorWidth: number,
  doorHeight: number,
  style: LayoutStyle,
  gapBetweenMagnets: number,
  blockedAreas: Rect[] = [],
): Map<string, Rect> {
  if (magnets.length === 0) return new Map();
  for (const magnet of magnets) {
    if (magnet.width > doorWidth || magnet.height > doorHeight) throw new Error(`${magnet.name ?? "A magnet"} is bigger than the area you marked.`.replace(/^the /, "The "));
  }
  const wishedSpots = wishedSpotsInUnitSquare(magnets, style);
  // Start from a grid with the door's proportions, so the gradient runs both across and down;
  // put more magnets per row only when the rows would not fit otherwise.
  const averageWidth = magnets.reduce((sum, magnet) => sum + magnet.width, 0) / magnets.length;
  const averageHeight = magnets.reduce((sum, magnet) => sum + magnet.height, 0) / magnets.length;
  // A grid with the door's own proportions: as many across as down, counted in magnet sizes.
  const roomAcrossForEveryRoomDown = (doorWidth / averageWidth) / (doorHeight / averageHeight);
  const fewestPerRow = Math.max(1, Math.ceil(Math.sqrt(magnets.length * roomAcrossForEveryRoomDown)));
  for (const share of GAP_SHARES_TO_TRY) {
    for (let mostPerRow = fewestPerRow; mostPerRow <= magnets.length; mostPerRow++) {
      const places = packInRows(magnets, wishedSpots, doorWidth, doorHeight, gapBetweenMagnets * share, blockedAreas, mostPerRow);
      if (places) return places;
    }
  }
  throw new Error("The magnets do not fit in the area you marked, even packed closely. Mark a larger area or leave out a few magnets.");
}

/** A horizontal stretch of a row that is free of blocked areas. */
interface Stretch {
  left: number;
  right: number;
}

/** The stretches of the band from `top` to `bottom` that no blocked area touches. */
function freeStretches(top: number, bottom: number, doorWidth: number, blockedAreas: Rect[], gap: number): Stretch[] {
  let stretches: Stretch[] = [{ left: 0, right: doorWidth }];
  for (const blocked of blockedAreas) {
    if (blocked.y >= bottom + gap || blocked.y + blocked.height <= top - gap) continue;
    const cutLeft = blocked.x - gap;
    const cutRight = blocked.x + blocked.width + gap;
    stretches = stretches.flatMap((stretch) => {
      if (cutRight <= stretch.left || cutLeft >= stretch.right) return [stretch];
      const pieces: Stretch[] = [];
      if (cutLeft > stretch.left) pieces.push({ left: stretch.left, right: cutLeft });
      if (cutRight < stretch.right) pieces.push({ left: cutRight, right: stretch.right });
      return pieces;
    });
  }
  return stretches;
}

/**
 * Places items in a line, each as close to its wished start as it can be, keeping their order,
 * a gap between neighbours, and all of them between `lowest` and `highest` (the end of the last
 * item). Returns each item's start, or null if they do not fit. Two sweeps do it: one pushes
 * items forward off the item before, one pulls them back from the end.
 */
export function placeInLine(sizes: number[], wishedStarts: number[], lowest: number, highest: number, gap: number): number[] | null {
  const total = sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, sizes.length - 1);
  if (total > highest - lowest + 1e-9) return null;
  const starts = wishedStarts.map((wished, i) => Math.min(Math.max(wished, lowest), highest - sizes[i]));
  for (let i = 0; i < starts.length; i++) {
    const earliest = i === 0 ? lowest : starts[i - 1] + sizes[i - 1] + gap;
    starts[i] = Math.max(starts[i], earliest);
  }
  for (let i = starts.length - 1; i >= 0; i--) {
    const latest = i === starts.length - 1 ? highest - sizes[i] : starts[i + 1] - gap - sizes[i];
    starts[i] = Math.min(starts[i], latest);
  }
  return starts;
}

/**
 * Lays the magnets (already in order across) over the free stretches of a row, filling each
 * stretch in turn, and within a stretch puts each magnet as near its wished left edge as room
 * allows. Returns the left edge of each magnet, or null if they do not fit.
 */
function placeAcross(widths: number[], wishedLefts: number[], stretches: Stretch[], gap: number): number[] | null {
  const lefts: number[] = [];
  let next = 0;
  for (const stretch of stretches) {
    let used = 0;
    let count = 0;
    while (next + count < widths.length && used + (count > 0 ? gap : 0) + widths[next + count] <= stretch.right - stretch.left) {
      used += (count > 0 ? gap : 0) + widths[next + count];
      count++;
    }
    const placed = placeInLine(widths.slice(next, next + count), wishedLefts.slice(next, next + count), stretch.left, stretch.right, gap);
    if (!placed) return null;
    lefts.push(...placed);
    next += count;
  }
  return next === widths.length ? lefts : null;
}

function packInRows(
  magnets: MagnetToArrange[],
  wishedSpots: Point[],
  doorWidth: number,
  doorHeight: number,
  gap: number,
  blockedAreas: Rect[],
  mostPerRow: number,
): Map<string, Rect> | null {
  const byWishedHeight = magnets.map((_, i) => i).sort((p, q) => wishedSpots[p].y - wishedSpots[q].y || p - q);
  const rows: { top: number; height: number; members: number[] }[] = [];
  const acrossOrder = (members: number[]) => [...members].sort((p, q) => wishedSpots[p].x - wishedSpots[q].x || p - q);
  const wishedLeft = (i: number) => wishedSpots[i].x * (doorWidth - magnets[i].width);
  const layRow = (members: number[], top: number, height: number) => {
    const ordered = acrossOrder(members);
    const stretches = freeStretches(top, top + height, doorWidth, blockedAreas, gap);
    const lefts = placeAcross(ordered.map((i) => magnets[i].width), ordered.map(wishedLeft), stretches, gap);
    return lefts ? { ordered, lefts } : null;
  };
  const fitsInRow = (members: number[], top: number, height: number) => layRow(members, top, height) !== null;

  let top = 0;
  let next = 0;
  while (next < byWishedHeight.length) {
    const members: number[] = [];
    let height = 0;
    while (next < byWishedHeight.length && members.length < mostPerRow) {
      const candidate = byWishedHeight[next];
      const heightWithIt = Math.max(height, magnets[candidate].height);
      if (top + heightWithIt > doorHeight || !fitsInRow([...members, candidate], top, heightWithIt)) break;
      members.push(candidate);
      height = heightWithIt;
      next++;
    }
    if (members.length === 0) {
      // Not even one magnet fits here (a blocked area fills the band): try a little lower.
      top += Math.max(1, gap);
      if (top >= doorHeight) return null;
      continue;
    }
    rows.push({ top, height, members });
    top += height + gap;
    if (top > doorHeight + gap && next < byWishedHeight.length) return null;
  }

  // Move each row as near the height its magnets wish for as room allows, unless that would push a row into a blocked area.
  const wishedTops = rows.map((row) => {
    const averageWish = row.members.reduce((sum, i) => sum + wishedSpots[i].y, 0) / row.members.length;
    return averageWish * (doorHeight - row.height);
  });
  const tops = placeInLine(rows.map((row) => row.height), wishedTops, 0, doorHeight, gap);
  const moved = tops ? rows.map((row, r) => ({ ...row, top: tops[r] })) : rows;
  const movedStillFits = moved.every((row) => fitsInRow(row.members, row.top, row.height));
  const places = new Map<string, Rect>();
  for (const row of movedStillFits ? moved : rows) {
    const { ordered, lefts } = layRow(row.members, row.top, row.height)!;
    ordered.forEach((i, k) => {
      const magnet = magnets[i];
      // Each magnet sits in the middle of its row's height.
      places.set(magnet.id, { x: lefts[k], y: row.top + (row.height - magnet.height) / 2, width: magnet.width, height: magnet.height });
    });
  }
  return places;
}

/** Where each magnet would sit if only its colour mattered, as x and y between 0 and 1. */
function wishedSpotsInUnitSquare(magnets: MagnetToArrange[], style: LayoutStyle): Point[] {
  const count = magnets.length;
  if (style === "colour_wheel") {
    // Least colourful in the centre, most colourful at the rim, hue decides the direction.
    const rankByChroma = ranks(magnets.map((m) => chromaOf(m.colour)));
    return magnets.map((magnet, i) => {
      const radius = Math.sqrt((rankByChroma[i] + 0.5) / count);
      const angle = (hueDegreesOf(magnet.colour) * Math.PI) / 180;
      // Dividing by the larger of |cos| and |sin| stretches the round wheel so it fills the corners too.
      const stretch = Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)));
      return { x: 0.5 + (0.5 * radius * Math.cos(angle)) / stretch, y: 0.5 - (0.5 * radius * Math.sin(angle)) / stretch };
    });
  }
  const alongRainbow = positionsAlongRainbow(magnets);
  const rankByLightness = ranks(magnets.map((m) => -m.colour.lightness)); // 0 = lightest
  if (style === "light_to_dark") {
    return magnets.map((_, i) => ({ x: alongRainbow[i], y: (rankByLightness[i] + 0.5) / count }));
  }
  // diagonal_rainbow: the rainbow runs corner to corner; lighter magnets sit towards the top-right of the band.
  const raw = magnets.map((magnet, i) => {
    const acrossBand = isNeutral(magnet.colour) ? 0 : (rankByLightness[i] + 0.5) / count - 0.5;
    return { x: alongRainbow[i] - acrossBand * 0.5, y: alongRainbow[i] + acrossBand * 0.5 };
  });
  return stretchToUnitSquare(raw);
}

/**
 * A position from 0 to 1 for each magnet along a rainbow: colourful magnets in hue order,
 * followed by the whites, greys and blacks from light to dark. The rainbow is cut open at the
 * widest gap between hues, so that neighbours at both ends are as similar as possible.
 */
function positionsAlongRainbow(magnets: MagnetToArrange[]): number[] {
  const colourful = magnets.map((_, i) => i).filter((i) => !isNeutral(magnets[i].colour));
  const neutral = magnets.map((_, i) => i).filter((i) => isNeutral(magnets[i].colour));
  colourful.sort((p, q) => hueDegreesOf(magnets[p].colour) - hueDegreesOf(magnets[q].colour));
  let startAfter = colourful.length - 1;
  let widestGap = -1;
  for (let k = 0; k < colourful.length; k++) {
    const next = (k + 1) % colourful.length;
    const gap = (hueDegreesOf(magnets[colourful[next]].colour) - hueDegreesOf(magnets[colourful[k]].colour) + 360) % 360;
    if (gap > widestGap) {
      widestGap = gap;
      startAfter = k;
    }
  }
  const inHueOrder = colourful.map((_, k) => colourful[(startAfter + 1 + k) % colourful.length]);
  neutral.sort((p, q) => magnets[q].colour.lightness - magnets[p].colour.lightness);
  const order = [...inHueOrder, ...neutral];
  const positions = new Array<number>(magnets.length);
  order.forEach((magnetIndex, place) => (positions[magnetIndex] = (place + 0.5) / order.length));
  return positions;
}

/** For each value, how many values are smaller (ties broken by original order). */
function ranks(values: number[]): number[] {
  const order = values.map((_, i) => i).sort((p, q) => values[p] - values[q] || p - q);
  const result = new Array<number>(values.length);
  order.forEach((index, rank) => (result[index] = rank));
  return result;
}

function stretchToUnitSquare(points: Point[]): Point[] {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs), spanX = Math.max(...xs) - minX || 1;
  const minY = Math.min(...ys), spanY = Math.max(...ys) - minY || 1;
  return points.map((p) => ({ x: (p.x - minX) / spanX, y: (p.y - minY) / spanY }));
}
