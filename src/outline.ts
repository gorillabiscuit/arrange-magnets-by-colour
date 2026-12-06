import { Point, Rect } from "./geometry";

/** Whether a point lies inside a closed outline given as its corner points in order. */
export function pointIsInsideOutline(point: Point, outline: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i];
    const b = outline[j];
    const edgeCrossesThePointsHeight = a.y > point.y !== b.y > point.y;
    if (edgeCrossesThePointsHeight && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * The parts of the door that lie inside any of the outlines, as a set of rectangles. The door
 * is cut into small square cells; a cell whose centre is inside an outline is covered, and
 * neighbouring covered cells are joined into as few rectangles as possible.
 */
export function rectsInsideOutlines(outlines: Point[][], doorWidth: number, doorHeight: number, cellSize: number): Rect[] {
  for (const outline of outlines) if (outline.length < 3) throw new Error("An outline needs at least three points.");
  const columns = Math.ceil(doorWidth / cellSize);
  const rows = Math.ceil(doorHeight / cellSize);
  const finished: Rect[] = [];
  /** Rectangles still growing downwards, keyed by the columns they span. */
  let growing = new Map<string, Rect>();
  for (let row = 0; row < rows; row++) {
    const stillGrowing = new Map<string, Rect>();
    let runStart = -1;
    for (let column = 0; column <= columns; column++) {
      const centre = { x: (column + 0.5) * cellSize, y: (row + 0.5) * cellSize };
      const isCovered = column < columns && outlines.some((outline) => pointIsInsideOutline(centre, outline));
      if (isCovered && runStart === -1) runStart = column;
      if (!isCovered && runStart !== -1) {
        const key = `${runStart}-${column}`;
        const above = growing.get(key);
        const x = runStart * cellSize;
        const width = Math.min(doorWidth, column * cellSize) - x;
        const bottom = Math.min(doorHeight, (row + 1) * cellSize);
        if (above) {
          above.height = bottom - above.y;
          stillGrowing.set(key, above);
          growing.delete(key);
        } else {
          stillGrowing.set(key, { x, y: row * cellSize, width, height: bottom - row * cellSize });
        }
        runStart = -1;
      }
    }
    finished.push(...growing.values());
    growing = stillGrowing;
  }
  finished.push(...growing.values());
  return finished;
}
