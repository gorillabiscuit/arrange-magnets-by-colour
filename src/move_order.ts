import { distanceBetween, growRect, Point, Rect, rectCentre, rectsOverlap } from "./geometry";

export interface MagnetPosition {
  id: string;
  /** Where the magnet is on the door right now. */
  current: Rect;
  /** Where the chosen layout wants it. */
  target: Rect;
}

export interface NextMove {
  magnetId: string;
  /** "place" puts the magnet on its final spot; "park" moves it to an empty spot because it is in another magnet's way. */
  kind: "place" | "park";
  destination: Rect;
}

export interface MoveChoiceOptions {
  /** Parts of the door where no magnet can go (a handle, a non-magnetic panel). */
  blockedAreas?: Rect[];
  /** Magnets the user asked to leave for later. They are only suggested when nothing else can be placed. */
  magnetIdsToLeaveForLater?: Set<string>;
  /** Suggest the placeable magnet nearest this point, to save reaching across the door. */
  preferNear?: Point;
}

export function isOnItsTarget(magnet: MagnetPosition, placementTolerance: number): boolean {
  return distanceBetween(rectCentre(magnet.current), rectCentre(magnet.target)) <= placementTolerance;
}

/**
 * The other magnets sitting on the spot where `mover` has to go.
 * A magnet that is on its target counts as filling exactly its target: targets never overlap, so it is in
 * nobody's way even when it sits a few pixels off. Any other magnet fills where it is now, plus a hair.
 */
export function magnetsInTheWayOf<M extends MagnetPosition>(mover: MagnetPosition, magnets: M[], placementTolerance: number): M[] {
  return magnets.filter(
    (other) =>
      other.id !== mover.id &&
      rectsOverlap(isOnItsTarget(other, placementTolerance) ? other.target : growRect(other.current, 2), mover.target),
  );
}

/**
 * Suggests which magnet to move next, or returns null when every magnet is on its target.
 * A magnet is only ever sent to a spot that no other magnet occupies.
 */
export function chooseNextMove(
  magnets: MagnetPosition[],
  doorWidth: number,
  doorHeight: number,
  placementTolerance: number,
  options: MoveChoiceOptions = {},
): NextMove | null {
  const waiting = magnets.filter((magnet) => !isOnItsTarget(magnet, placementTolerance));
  if (waiting.length === 0) return null;

  const placeable = waiting.filter((magnet) => magnetsInTheWayOf(magnet, magnets, placementTolerance).length === 0);
  const notLeftForLater = placeable.filter((magnet) => !options.magnetIdsToLeaveForLater?.has(magnet.id));
  const candidates = notLeftForLater.length > 0 ? notLeftForLater : placeable;
  if (candidates.length > 0) {
    let best = candidates[0];
    if (options.preferNear) {
      const distanceTo = (magnet: MagnetPosition) => distanceBetween(rectCentre(magnet.current), options.preferNear!);
      for (const magnet of candidates) if (distanceTo(magnet) < distanceTo(best)) best = magnet;
    }
    return { magnetId: best.id, kind: "place", destination: best.target };
  }

  // Every remaining target is occupied. Free the target with the fewest magnets on it by parking one of them.
  // A magnet the user said "skip" to is only asked to move out of the way when no other choice is left.
  const leftForLater = (magnet: MagnetPosition) => options.magnetIdsToLeaveForLater?.has(magnet.id) ?? false;
  const blockersOf = (magnet: MagnetPosition) => magnetsInTheWayOf(magnet, magnets, placementTolerance);
  const freeable = waiting.filter((magnet) => blockersOf(magnet).some((blocker) => !leftForLater(blocker)));
  const choices = freeable.length > 0 ? freeable : waiting;
  let easiestToFree = choices[0];
  for (const magnet of choices) {
    if (blockersOf(magnet).length < blockersOf(easiestToFree).length) easiestToFree = magnet;
  }
  const blockers = blockersOf(easiestToFree);
  const magnetToPark = blockers.find((blocker) => !leftForLater(blocker)) ?? blockers[0];
  const destination = findParkingSpot(magnetToPark, easiestToFree.target, magnets, waiting, doorWidth, doorHeight, options.blockedAreas ?? []);
  return { magnetId: magnetToPark.id, kind: "park", destination };
}

/**
 * An empty spot for a magnet that is in the way, preferring spots that are on nobody's
 * unfinished target, then the nearest. The spot must clear the target being freed and must
 * move the magnet off where it is now; otherwise "park it" would leave everything as it was
 * and the same instruction would come round forever.
 */
function findParkingSpot(
  magnetToPark: MagnetPosition,
  spotBeingFreed: Rect,
  allMagnets: MagnetPosition[],
  waiting: MagnetPosition[],
  doorWidth: number,
  doorHeight: number,
  blockedAreas: Rect[],
): Rect {
  const { width, height } = magnetToPark.current;
  const clearance = 2;
  // Every second pixel, plus the far edges of the door, which a coarser grid could step over.
  const positions = (room: number) => {
    const list: number[] = [];
    for (let at = 0; at <= room; at += 2) list.push(at);
    if (room >= 0 && list.at(-1) !== room) list.push(room);
    return list;
  };
  let best: Rect | null = null;
  let bestTargetsCovered = Infinity;
  let bestDistance = Infinity;
  for (const y of positions(doorHeight - height)) {
    for (const x of positions(doorWidth - width)) {
      const spot = { x, y, width, height };
      const roomy = growRect(spot, clearance);
      if (blockedAreas.some((blocked) => rectsOverlap(blocked, roomy))) continue;
      if (rectsOverlap(spot, spotBeingFreed) || rectsOverlap(spot, magnetToPark.current)) continue;
      if (allMagnets.some((other) => other.id !== magnetToPark.id && rectsOverlap(other.current, roomy))) continue;
      const targetsCovered = waiting.filter((other) => other.id !== magnetToPark.id && rectsOverlap(other.target, roomy)).length;
      const distance = distanceBetween(rectCentre(spot), rectCentre(magnetToPark.current));
      if (targetsCovered < bestTargetsCovered || (targetsCovered === bestTargetsCovered && distance < bestDistance)) {
        best = spot;
        bestTargetsCovered = targetsCovered;
        bestDistance = distance;
      }
    }
  }
  if (!best) throw new Error("There is no empty spot on the door to park a magnet. Take one magnet off the door and scan again.");
  return best;
}
