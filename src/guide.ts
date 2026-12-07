import { appearanceOf, bestMatchWithin, changedAreas, GreyPicture, greyPictureFrom, MagnetAppearance } from "./door_watch";
import { distanceBetween, growRect, overlapArea, Point, Rect, rectCentre, rectContainsPoint } from "./geometry";
import { INDEX_FINGER_TIP, THUMB_TIP } from "./hand_tracking";
import { chooseNextMove, isOnItsTarget, magnetsInTheWayOf, NextMove } from "./move_order";
import { VoiceCommand } from "./voice_commands";

export interface GuidedMagnet {
  id: string;
  name: string;
  /** A plain colour word such as "red", used when describing the magnet aloud. */
  colourName: string;
  current: Rect;
  target: Rect;
  /** Where it was in the scan picture, which is where its appearance is taken from. */
  scannedAt: Rect;
}

/** What the camera shows at one moment, already converted to door coordinates. */
export interface Observation {
  /** The flattened door picture from the camera. */
  picture: ImageData;
  /** The 21 points of each visible hand. */
  hands: Point[][];
  nowMilliseconds: number;
}

export interface GuideOutput {
  /** The standing instruction: shown on screen and spoken when it changes. */
  instruction: string;
  /**
   * True for short steering while a magnet is carried ("Left.", "There. Let go."). These may be
   * said again after a few seconds; any other instruction is said once.
   */
  isDirection: boolean;
  /** A one-off answer to a spoken command, to be spoken straight away. */
  reply: string | null;
  /** Outline this: the magnet to pick up. */
  pickUpFrom: Rect | null;
  /** Outline this: where it has to go. */
  putDownAt: Rect | null;
  /** After a whole-door check: the spots whose magnet is not there yet, outlined until they are filled. */
  stillToFix: Rect[];
  magnetId: string | null;
  finished: boolean;
  placedCount: number;
}

type Stage =
  | { name: "waiting_for_pick_up"; move: NextMove }
  | { name: "lifted_magnet_must_go_back"; move: NextMove; liftedMagnetId: string; why: "already_in_place" | "its_spot_is_taken" }
  /** `afterUndo`: the magnet is only accepted once it is seen being put down again, not just found on its spot. */
  | { name: "carrying"; move: NextMove; startedAt: number | null; afterUndo?: boolean }
  | { name: "finished" };

/** A reading must repeat this many checks in a row before it is believed, so one odd frame changes nothing. */
const CHECKS_IN_A_ROW_TO_BELIEVE = 2;
/** At or above this likeness a magnet's picture counts as being at a spot. */
const LIKENESS_OF_A_MAGNET_THAT_IS_THERE = 0.5;
/** Below this likeness a magnet's picture counts as gone from its spot. The gap to the line above stops flickering. */
const LIKENESS_OF_A_MAGNET_THAT_IS_GONE = 0.3;
/** Searching the whole door for one magnet takes a few tenths of a second, so a check looks for at most this many. */
const MOST_MAGNETS_SEARCHED_FOR_PER_CHECK = 15;
/** A magnet found by searching the whole door must match more closely, since look-alikes elsewhere can match too. */
const LIKENESS_OF_A_MAGNET_FOUND_BY_SEARCH = 0.65;
/** A magnet that is still there may sit a few pixels from where it was last seen; it is searched for this far around. */
const PIXELS_A_MAGNET_MAY_HAVE_SHIFTED = 3;

/** After a magnet is lifted, the sentence saying where it goes gets this long before "left, up" directions start. */
const MILLISECONDS_TO_SAY_WHERE_IT_GOES = 2500;

/**
 * Walks the user through the moves. Call `step` a few times per second with what the camera
 * sees; it returns what to say and what to outline. Spoken commands arrive through `hearCommand`.
 *
 * The guide suggests a magnet, but the user may lift any magnet that still has to move and
 * whose spot is free; the guide then goes along with that one.
 *
 * How it sees (see door_watch.ts): a magnet is lifted when its own picture, taken from the scan,
 * is no longer at its spot and no hand is over it. A magnet is put down where the door changed
 * since the last still picture and the magnet's picture is found there.
 */
export class Guide {
  private currentStage!: Stage;
  private wholeDoorCheckAsked = false;
  private wholeDoorSearchesLeft = 0;
  /** Ids of the magnets the last whole-door check found not on their spot. */
  private idsStillToFix = new Set<string>();
  /** The door as it looked after the last thing that happened; changes are measured against it. */
  private stillPicture: GreyPicture | null = null;
  private takeNewStillPicture = true;
  private readonly appearances = new Map<string, MagnetAppearance>();
  private isPaused = false;
  private replyWaitingToBeSpoken: string | null = null;
  /** The last move accepted, and where its magnet was before it, so "undo" can put things back. */
  private lastAcceptedMove: (NextMove & { magnetWasAt: Rect }) | null = null;
  private readonly magnetIdsToLeaveForLater = new Set<string>();
  private readonly checksInARow = new Map<string, number>();
  private readonly placementTolerance: number;
  private readonly handReach: number;

  constructor(
    private readonly magnets: GuidedMagnet[],
    private readonly doorWidth: number,
    private readonly doorHeight: number,
    scanPicture: ImageData,
    private readonly blockedAreas: Rect[] = [],
  ) {
    const longestSide = Math.max(doorWidth, doorHeight);
    this.placementTolerance = Math.max(6, longestSide * 0.012);
    this.handReach = longestSide * 0.06;
    for (const magnet of magnets) this.appearances.set(magnet.id, appearanceOf(scanPicture, magnet.scannedAt));
    this.stage = this.stageForNextMove();
  }

  /** Every change of stage means something happened on the door, so the next picture becomes the new still picture. */
  private get stage(): Stage {
    return this.currentStage;
  }
  private set stage(next: Stage) {
    this.currentStage = next;
    this.takeNewStillPicture = true;
  }

  get isPausedNow(): boolean {
    return this.isPaused;
  }

  step(observation: Observation): GuideOutput {
    const grey = greyPictureFrom(observation.picture);
    if (this.takeNewStillPicture || !this.stillPicture) {
      this.stillPicture = grey;
      this.takeNewStillPicture = false;
    }
    const seen: Seen = { ...observation, grey };
    if (this.isPaused) return this.output("Paused.");
    if (this.wholeDoorCheckAsked) {
      this.wholeDoorCheckAsked = false;
      this.checkWholeDoor(seen);
      return this.output(null);
    }
    if (this.stage.name === "waiting_for_pick_up") this.watchForPickUp(this.stage, seen);
    else if (this.stage.name === "lifted_magnet_must_go_back") this.watchForMagnetPutBack(this.stage, seen);
    if (this.stage.name === "carrying") return this.guideToDestination(this.stage, seen);
    return this.output(null);
  }

  hearCommand(command: VoiceCommand): void {
    if (command === "pause") {
      this.isPaused = true;
      this.replyWaitingToBeSpoken = "Paused.";
      return;
    }
    if (command === "continue") {
      this.isPaused = false;
      this.replyWaitingToBeSpoken = "Going on.";
      return;
    }
    if (this.isPaused) return;
    if (this.stage.name === "finished") {
      this.replyWaitingToBeSpoken = "Every magnet is in place.";
      return;
    }
    const stage = this.stage;
    const magnetInPlay = this.magnetById(stage.name === "lifted_magnet_must_go_back" ? stage.liftedMagnetId : stage.move.magnetId);
    switch (command) {
      case "done":
        // Said before anything was picked up, "done" still counts; saying so out loud lets a mistaken "done" be undone.
        if (stage.name === "waiting_for_pick_up") this.replyWaitingToBeSpoken = `OK, ${magnetInPlay.name} counted as on its spot.`;
        this.confirmCurrentMoveByHand();
        break;
      case "skip":
        if (stage.name !== "waiting_for_pick_up") {
          this.replyWaitingToBeSpoken = "Finish this one first.";
        } else {
          this.magnetIdsToLeaveForLater.add(stage.move.magnetId);
          this.stage = this.stageForNextMove();
        }
        break;
      case "repeat":
        this.replyWaitingToBeSpoken = this.standingInstruction();
        break;
      case "which_one":
        this.replyWaitingToBeSpoken = this.describeMagnet(magnetInPlay);
        break;
      case "where":
        this.replyWaitingToBeSpoken =
          stage.name === "lifted_magnet_must_go_back"
            ? `Put it back, ${this.placeInWords(rectCentre(magnetInPlay.current))}.`
            : `It goes ${this.spotInWords(stage.move.destination, stage.move.magnetId)}.`;
        break;
      case "undo":
        if (!this.lastAcceptedMove) {
          this.replyWaitingToBeSpoken = "There is nothing to go back to.";
        } else {
          this.checksInARow.clear();
          const backTo = this.lastAcceptedMove;
          // The magnet no longer counts as placed, and is not accepted again just because something is on its spot.
          this.magnetById(backTo.magnetId).current = backTo.magnetWasAt;
          this.stage = { name: "carrying", move: backTo, startedAt: null, afterUndo: true };
          this.replyWaitingToBeSpoken = `Back to ${this.magnetById(backTo.magnetId).name}. It goes ${this.spotInWords(backTo.destination, backTo.magnetId)}.`;
          this.lastAcceptedMove = null;
        }
        break;
      case "check":
        // Done on the next camera picture, which the check needs.
        this.wholeDoorCheckAsked = true;
        this.wholeDoorSearchesLeft = MOST_MAGNETS_SEARCHED_FOR_PER_CHECK;
        break;
      case "how_many_left":
        this.replyWaitingToBeSpoken = `${this.magnets.length - this.placedCount()} to go.`;
        break;
    }
  }

  /** The user says so: the magnet in play is where it should be. Also the fallback when the camera cannot tell. */
  confirmCurrentMoveByHand(): void {
    if (this.stage.name === "finished") return;
    if (this.stage.name !== "lifted_magnet_must_go_back") {
      const magnet = this.magnetById(this.stage.move.magnetId);
      this.lastAcceptedMove = { ...this.stage.move, magnetWasAt: magnet.current };
      magnet.current = this.stage.move.destination;
    }
    this.stage = this.stageForNextMove();
  }

  private stageForNextMove(): Stage {
    this.checksInARow.clear();
    const move = chooseNextMove(this.magnets, this.doorWidth, this.doorHeight, this.placementTolerance, {
      blockedAreas: this.blockedAreas,
      magnetIdsToLeaveForLater: this.magnetIdsToLeaveForLater,
      preferNear: this.lastAcceptedMove ? rectCentre(this.lastAcceptedMove.destination) : undefined,
    });
    return move ? { name: "waiting_for_pick_up", move } : { name: "finished" };
  }

  private watchForPickUp(stage: Extract<Stage, { name: "waiting_for_pick_up" }>, observation: Seen): void {
    for (const magnet of this.magnets) {
      const looksLifted =
        !this.handIsNear(magnet.current, observation) && this.likenessAtItsSpot(magnet, observation) < LIKENESS_OF_A_MAGNET_THAT_IS_GONE;
      if (!this.believed(`lifted:${magnet.id}`, looksLifted)) continue;
      this.checksInARow.clear();
      if (magnet.id === stage.move.magnetId) {
        this.stage = { name: "carrying", move: stage.move, startedAt: null };
      } else if (isOnItsTarget(magnet, this.placementTolerance)) {
        this.stage = { name: "lifted_magnet_must_go_back", move: stage.move, liftedMagnetId: magnet.id, why: "already_in_place" };
      } else if (magnetsInTheWayOf(magnet, this.magnets, this.placementTolerance).length > 0) {
        this.stage = { name: "lifted_magnet_must_go_back", move: stage.move, liftedMagnetId: magnet.id, why: "its_spot_is_taken" };
      } else {
        // Not the suggested magnet, but it still has to move and its spot is free: go along with the user's choice.
        this.stage = { name: "carrying", move: { magnetId: magnet.id, kind: "place", destination: magnet.target }, startedAt: null };
      }
      return;
    }
  }

  private watchForMagnetPutBack(stage: Extract<Stage, { name: "lifted_magnet_must_go_back" }>, observation: Seen): void {
    const liftedMagnet = this.magnetById(stage.liftedMagnetId);
    const whereItIsNow = this.findPutDownMagnet(liftedMagnet, rectCentre(liftedMagnet.current), observation);
    if (!this.believed("put_back", whereItIsNow !== null)) return;
    liftedMagnet.current = whereItIsNow!;
    // It may have gone back to a slightly different place, so plan again from where things are now.
    this.stage = this.stageForNextMove();
  }

  private guideToDestination(stage: Extract<Stage, { name: "carrying" }>, observation: Seen): GuideOutput {
    stage.startedAt ??= observation.nowMilliseconds;
    const magnet = this.magnetById(stage.move.magnetId);
    if (stage.afterUndo) {
      // After "undo" the magnet may still be on its spot. Once it is seen gone from there, it is being
      // placed again: start measuring changes from that moment and accept it the usual way.
      const spot = stage.move.destination;
      const appearance = this.appearances.get(magnet.id)!;
      const likenessOnSpot = bestMatchWithin(appearance, observation.grey, observation.picture, growRect(spot, PIXELS_A_MAGNET_MAY_HAVE_SHIFTED))?.likeness ?? 0;
      if (!this.handIsNear(spot, observation) && likenessOnSpot < LIKENESS_OF_A_MAGNET_THAT_IS_GONE) {
        stage.afterUndo = false;
        this.stillPicture = observation.grey;
      }
    }
    const destinationCentre = rectCentre(stage.move.destination);
    // Also look for it right on its spot: a quick move can be over before the still picture that
    // changes are measured against was taken, and then no change would show.
    const whereItIsNow =
      this.findPutDownMagnet(magnet, destinationCentre, observation) ??
      (stage.afterUndo ? null : this.findOnItsSpot(magnet, stage.move.destination, observation));

    if (whereItIsNow) {
      const offBy = subtract(rectCentre(whereItIsNow), destinationCentre);
      const isOnTheSpot = Math.hypot(offBy.x, offBy.y) <= this.placementTolerance;
      if (this.believed("on_the_spot", isOnTheSpot)) {
        this.lastAcceptedMove = { ...stage.move, magnetWasAt: magnet.current };
        magnet.current = whereItIsNow;
        this.stage = this.stageForNextMove();
        // Every tenth magnet gets a count, so a long session has milestones you can hear.
        const placed = this.placedCount();
        const remaining = this.magnets.length - placed;
        const milestone = placed % 10 === 0 && remaining > 0 ? `That's ${placed}, ${remaining} to go. ` : "";
        return this.output(`Yes. ${milestone}${this.standingInstruction()}`);
      }
      // "Hold on" could be heard as "keep holding it"; this only says the camera is looking.
      // ("Checking" is avoided: it sounds like the spoken command "check".)
      if (isOnTheSpot) return this.output("One moment.", true);
      return this.output(`Not quite. Move it ${this.directionWords(offBy)}.`, true);
    }
    this.checksInARow.delete("on_the_spot");

    const stillSayingWhereItGoes = observation.nowMilliseconds - stage.startedAt < MILLISECONDS_TO_SAY_WHERE_IT_GOES;
    const pinchPoint = this.pinchPointNearest(destinationCentre, observation);
    if (!pinchPoint || stillSayingWhereItGoes) return this.output(null);
    const offBy = subtract(pinchPoint, destinationCentre);
    if (Math.hypot(offBy.x, offBy.y) <= this.placementTolerance * 1.5) return this.output("There. Let go.", true);
    return this.output(capitalise(this.directionWords(offBy)) + ".", true);
  }

  /** The sentence that describes the current stage when nothing more specific is going on. */
  private standingInstruction(): string {
    const stage = this.stage;
    if (stage.name === "finished") return "Finished. Every magnet is in place.";
    if (stage.name === "lifted_magnet_must_go_back") {
      const lifted = this.magnetById(stage.liftedMagnetId);
      return stage.why === "already_in_place"
        ? `${capitalise(lifted.name)} is already in place. Put it back, ${this.placeInWords(rectCentre(lifted.current))}.`
        : `The spot for ${lifted.name} is still taken. Put it back for now, ${this.placeInWords(rectCentre(lifted.current))}.`;
    }
    const magnet = this.magnetById(stage.move.magnetId);
    if (stage.name === "carrying") {
      const spot = this.spotInWords(stage.move.destination, magnet.id);
      return stage.move.kind === "park" ? `Move ${magnet.name} out of the way, to the ${spot}.` : `${capitalise(magnet.name)} goes ${spot}.`;
    }
    const where = this.placeInWords(rectCentre(magnet.current));
    return stage.move.kind === "park" ? `${capitalise(magnet.name)} is in the way. Pick it up first, ${where}.` : `Pick up ${magnet.name}, ${where}.`;
  }

  private output(instructionForNow: string | null, isDirection = false): GuideOutput {
    const reply = this.replyWaitingToBeSpoken;
    this.replyWaitingToBeSpoken = null;
    const instruction = instructionForNow ?? this.standingInstruction();
    const stage = this.stage;
    if (stage.name === "finished" || this.isPaused) {
      return { instruction, isDirection, reply, stillToFix: this.spotsStillToFix(), pickUpFrom: null, putDownAt: null, magnetId: null, finished: stage.name === "finished", placedCount: this.placedCount() };
    }
    if (stage.name === "lifted_magnet_must_go_back") {
      const lifted = this.magnetById(stage.liftedMagnetId);
      return { instruction, isDirection, reply, stillToFix: this.spotsStillToFix(), pickUpFrom: null, putDownAt: lifted.current, magnetId: lifted.id, finished: false, placedCount: this.placedCount() };
    }
    return {
      instruction,
      isDirection,
      reply,
      stillToFix: this.spotsStillToFix(),
      pickUpFrom: stage.name === "waiting_for_pick_up" ? this.magnetById(stage.move.magnetId).current : null,
      putDownAt: stage.move.destination,
      magnetId: stage.move.magnetId,
      finished: false,
      placedCount: this.placedCount(),
    };
  }

  private spotsStillToFix(): Rect[] {
    return this.magnets.filter((magnet) => this.idsStillToFix.has(magnet.id) && !isOnItsTarget(magnet, this.placementTolerance)).map((magnet) => magnet.target);
  }

  private placedCount(): number {
    return this.magnets.filter((magnet) => isOnItsTarget(magnet, this.placementTolerance)).length;
  }

  /** True once `condition` has held for enough checks in a row. */
  private believed(key: string, condition: boolean): boolean {
    const count = condition ? (this.checksInARow.get(key) ?? 0) + 1 : 0;
    this.checksInARow.set(key, count);
    return count >= CHECKS_IN_A_ROW_TO_BELIEVE;
  }

  /** How much the picture at the magnet's last known spot (allowing a small shift) looks like the magnet. */
  private likenessAtItsSpot(magnet: GuidedMagnet, observation: Seen): number {
    const searchArea = growRect(magnet.current, PIXELS_A_MAGNET_MAY_HAVE_SHIFTED);
    return bestMatchWithin(this.appearances.get(magnet.id)!, observation.grey, observation.picture, searchArea)?.likeness ?? 0;
  }

  private handIsNear(rect: Rect, observation: Seen): boolean {
    const reachable = growRect(rect, this.handReach);
    return observation.hands.some((hand) => hand.some((point) => rectContainsPoint(reachable, point)));
  }

  /** The area each visible hand could be covering. */
  private handAreas(observation: Seen): Rect[] {
    return observation.hands.map((hand) => {
      const xs = hand.map((point) => point.x);
      const ys = hand.map((point) => point.y);
      const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
      return growRect(box, this.handReach);
    });
  }

  /**
   * Looks for a magnet that has been put down: an area that changed since the last still
   * picture, with no hand on it, where the magnet's own picture is found. Returns the match
   * nearest `nearestTo`.
   */
  private findPutDownMagnet(magnet: GuidedMagnet, nearestTo: Point, observation: Seen): Rect | null {
    const appearance = this.appearances.get(magnet.id)!;
    const magnetArea = appearance.width * appearance.height;
    const leaveOut = [...this.handAreas(observation), ...this.blockedAreas];
    let best: Rect | null = null;
    for (const changed of changedAreas(this.stillPicture!, observation.grey, leaveOut, Math.round(0.25 * magnetArea))) {
      const searchArea = growRect(changed, Math.max(appearance.width, appearance.height) * 0.6);
      const match = bestMatchWithin(appearance, observation.grey, observation.picture, searchArea);
      if (!match || match.likeness < LIKENESS_OF_A_MAGNET_THAT_IS_THERE) continue;
      // The search area reaches a little past the change; a match lying mostly outside it is a look-alike neighbour.
      if (overlapArea(match.box, changed) < 0.5 * magnetArea) continue;
      if (!best || distanceBetween(rectCentre(match.box), nearestTo) < distanceBetween(rectCentre(best), nearestTo)) best = match.box;
    }
    return best;
  }

  /**
   * Looks at every magnet's spot at once, for when magnets were placed without the step-by-step
   * guide (for example working from a picture of the finished door). Each magnet found on its
   * spot counts as placed; the rest are outlined and the guide carries on with those.
   */
  private checkWholeDoor(observation: Seen): void {
    if (this.stage.name === "lifted_magnet_must_go_back" || this.stage.name === "carrying") {
      this.replyWaitingToBeSpoken = "Finish this one first, then try again.";
      return;
    }
    const toSearchFor: GuidedMagnet[] = [];
    const confirmed: Rect[] = [];
    for (const magnet of this.magnets) {
      const onItsSpot = this.findOnItsSpot(magnet, magnet.target, observation);
      const alreadyCountedAsPlaced = isOnItsTarget(magnet, this.placementTolerance);
      // A look-alike on the spot can match too. A magnet cannot be in two places, so it only counts
      // as on its spot if its picture is gone from where it was before.
      const stillWhereItWas = !alreadyCountedAsPlaced && this.likenessAtItsSpot(magnet, observation) >= LIKENESS_OF_A_MAGNET_THAT_IS_THERE;
      if (onItsSpot && !stillWhereItWas) {
        magnet.current = onItsSpot;
        confirmed.push(onItsSpot);
      } else if (stillWhereItWas) {
        confirmed.push(magnet.current);
      } else {
        // Counted as placed but not seen there (a mistaken "done"), or moved somewhere else: look for it.
        toSearchFor.push(magnet);
      }
    }
    const notFound: GuidedMagnet[] = [];
    for (const magnet of toSearchFor) {
      const found = this.searchWholeDoor(magnet, observation, confirmed);
      if (found) {
        magnet.current = found;
        confirmed.push(found);
      } else {
        notFound.push(magnet);
      }
    }
    const stillToFix = this.magnets.filter((magnet) => !isOnItsTarget(magnet, this.placementTolerance));
    this.idsStillToFix = new Set(stillToFix.map((magnet) => magnet.id));
    this.stage = this.stageForNextMove();
    const placed = this.magnets.length - stillToFix.length;
    const missing =
      notFound.length === 0
        ? ""
        : ` I could not find ${notFound.slice(0, 3).map((magnet) => magnet.name).join(", ")}${notFound.length > 3 ? ` and ${notFound.length - 3} more` : ""}.`;
    this.replyWaitingToBeSpoken =
      stillToFix.length === 0
        ? `All ${placed} magnets are in place.`
        : `${placed} in place, ${stillToFix.length} to fix. The red outlines show the spots.${missing}`;
  }

  /**
   * Looks for a magnet anywhere on the door, for when it was moved without the guide watching.
   * Slow (the whole door is searched), so only a limited number are looked for per check.
   */
  private searchWholeDoor(magnet: GuidedMagnet, observation: Seen, takenSpots: Rect[]): Rect | null {
    if (this.wholeDoorSearchesLeft <= 0) return null;
    this.wholeDoorSearchesLeft--;
    const everywhere = { x: 0, y: 0, width: this.doorWidth, height: this.doorHeight };
    const match = bestMatchWithin(this.appearances.get(magnet.id)!, observation.grey, observation.picture, everywhere);
    if (!match || match.likeness < LIKENESS_OF_A_MAGNET_FOUND_BY_SEARCH) return null;
    const area = match.box.width * match.box.height;
    if (takenSpots.some((spot) => overlapArea(spot, match.box) > 0.5 * area)) return null; // that is another magnet
    return match.box;
  }

  /** The magnet, if its picture is on (or within a few pixels of) the given spot and no hand is over it. */
  private findOnItsSpot(magnet: GuidedMagnet, spot: Rect, observation: Seen): Rect | null {
    if (this.handIsNear(spot, observation)) return null;
    const match = bestMatchWithin(this.appearances.get(magnet.id)!, observation.grey, observation.picture, growRect(spot, this.placementTolerance * 2));
    return match && match.likeness >= LIKENESS_OF_A_MAGNET_THAT_IS_THERE ? match.box : null;
  }

  /** The point between thumb tip and index fingertip (where a held magnet is) of the hand nearest `nearestTo`. */
  private pinchPointNearest(nearestTo: Point, observation: Seen): Point | null {
    let best: Point | null = null;
    for (const hand of observation.hands) {
      const pinch = { x: (hand[THUMB_TIP].x + hand[INDEX_FINGER_TIP].x) / 2, y: (hand[THUMB_TIP].y + hand[INDEX_FINGER_TIP].y) / 2 };
      if (!best || distanceBetween(pinch, nearestTo) < distanceBetween(best, nearestTo)) best = pinch;
    }
    return best;
  }

  /** Which way to move, given how far the magnet is from where it should be (magnet minus destination). */
  private directionWords(offBy: Point): string {
    const words: { word: string; size: number }[] = [];
    if (Math.abs(offBy.x) > this.placementTolerance) words.push({ word: offBy.x > 0 ? "left" : "right", size: Math.abs(offBy.x) });
    if (Math.abs(offBy.y) > this.placementTolerance) words.push({ word: offBy.y > 0 ? "up" : "down", size: Math.abs(offBy.y) });
    if (words.length === 0) return offBy.x > 0 ? "a touch left" : "a touch right";
    words.sort((p, q) => q.size - p.size);
    const isSmallMove = Math.hypot(offBy.x, offBy.y) < this.placementTolerance * 4;
    return (isSmallMove ? "a little " : "") + words.map((w) => w.word).join(" and ");
  }

  private placeInWords(point: Point): string {
    const row = point.y < this.doorHeight / 3 ? "top" : point.y < (2 * this.doorHeight) / 3 ? "middle" : "bottom";
    const column = point.x < this.doorWidth / 3 ? "left" : point.x < (2 * this.doorWidth) / 3 ? "centre" : "right";
    return row === "middle" && column === "centre" ? "in the middle" : `${row} ${column}`;
  }

  /** A spot described for someone who is not looking at the screen: the part of the door, and the nearest magnet to steer by. */
  private spotInWords(spot: Rect, magnetIdBeingMoved: string): string {
    const centre = rectCentre(spot);
    const landmark = this.nearestOtherMagnet(centre, magnetIdBeingMoved);
    return landmark ? `${this.placeInWords(centre)}, ${this.sideInWords(centre, landmark)} ${landmark.name}` : this.placeInWords(centre);
  }

  private describeMagnet(magnet: GuidedMagnet): string {
    const centre = rectCentre(magnet.current);
    const landmark = this.nearestOtherMagnet(centre, magnet.id);
    const nextTo = landmark ? `, ${this.sideInWords(centre, landmark)} ${landmark.name}` : "";
    // "The red magnet. It is red" says the colour twice; the colour is only added when the name lacks it.
    const colour = magnet.name.toLowerCase().includes(magnet.colourName) ? "" : `It is ${magnet.colourName}, `;
    return `${capitalise(magnet.name)}. ${colour ? colour : "It is "}${this.placeInWords(centre)}${nextTo}.`;
  }

  /** The closest magnet to a point, if one is close enough to be a useful landmark. */
  /**
   * The closest magnet to a point that can serve as a landmark. Only a magnet whose name no
   * other magnet shares is used: "left of the blue magnet" means nothing when there are ten.
   */
  private nearestOtherMagnet(point: Point, exceptMagnetId: string): GuidedMagnet | null {
    const timesEachNameIsUsed = new Map<string, number>();
    for (const magnet of this.magnets) timesEachNameIsUsed.set(magnet.name.toLowerCase(), (timesEachNameIsUsed.get(magnet.name.toLowerCase()) ?? 0) + 1);
    let nearest: GuidedMagnet | null = null;
    for (const other of this.magnets) {
      if (other.id === exceptMagnetId) continue;
      if (timesEachNameIsUsed.get(other.name.toLowerCase())! > 1) continue;
      if (!nearest || distanceBetween(rectCentre(other.current), point) < distanceBetween(rectCentre(nearest.current), point)) nearest = other;
    }
    const closeEnough = Math.max(this.doorWidth, this.doorHeight) * 0.35;
    return nearest && distanceBetween(rectCentre(nearest.current), point) <= closeEnough ? nearest : null;
  }

  private sideInWords(point: Point, landmark: GuidedMagnet): string {
    const offset = subtract(point, rectCentre(landmark.current));
    if (Math.abs(offset.x) > Math.abs(offset.y)) return offset.x > 0 ? "right of" : "left of";
    return offset.y > 0 ? "below" : "above";
  }

  private magnetById(id: string): GuidedMagnet {
    const magnet = this.magnets.find((m) => m.id === id);
    if (!magnet) throw new Error(`Unknown magnet id ${id}`);
    return magnet;
  }
}

function subtract(first: Point, second: Point): Point {
  return { x: first.x - second.x, y: first.y - second.y };
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** An observation plus the brightness-only version of its picture, worked out once per step. */
type Seen = Observation & { grey: GreyPicture };
