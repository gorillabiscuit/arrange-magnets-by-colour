import { coloursInsideRect, colourWord, mainColourOf, Oklab, oklabFromRgb, rgbFromOklab } from "./colour";
import { cameraPointToDoor, DoorView, doorViewFromCorners, flattenCameraFrame } from "./flatten_door";
import { distanceBetween, overlapArea, Point, Rect, rectCentre, rectContainsPoint } from "./geometry";
import { gradientFromPlacedMagnets } from "./gradient_preview";
import { findMagnetsInPicture, FoundMagnet } from "./magnet_finder";
import { Guide, GuideOutput } from "./guide";
import { HandTracker, INDEX_FINGER_TIP, startHandTracker, THUMB_TIP } from "./hand_tracking";
import { arrangeMagnets, LAYOUT_STYLES, LayoutStyle } from "./layout";
import { listLocalModels, nameMagnetFromPicture } from "./name_magnets";
import { clearSavedSession, loadRecord, saveRecord } from "./saved_session";
import { pointIsInsideOutline, rectsInsideOutlines } from "./outline";
import { Voice } from "./speech";
import { listenForCommandsOnMicrophone, MicrophoneListener, SPOKEN_COMMANDS } from "./voice_commands";

/** Size of the flattened door picture along its longer side. All positions are in these pixels. */
const DOOR_LONGEST_SIDE_IN_PIXELS = 640;
/** Magnet cut-outs are taken from a picture this many times sharper than the working picture. */
const CUTOUT_DETAIL_SCALE = 3;
const GAP_BETWEEN_MAGNETS_IN_DOOR_PIXELS = 8;
const MILLISECONDS_BETWEEN_GUIDE_CHECKS = 200;

interface ScannedMagnet {
  id: string;
  name: string;
  colour: Oklab;
  /** Where it was on the door when scanned. */
  box: Rect;
  /** Where it is on the door now; changes as the guide moves magnets. */
  whereItIsNow: Rect;
  cutout: HTMLCanvasElement;
}

/** What survives a page reload. Cut-out pictures are left out: they are cut again from the saved door picture. */
interface SavedState {
  screen: ScreenName;
  cornersInCamera: Point[];
  cameraId: string | undefined;
  nextMagnetNumber: number;
  chosenStyle: LayoutStyle | null;
  blockedAreas?: Rect[];
  leftOutOutlinesInCamera?: Point[][];
  /** From before several outlines were possible: a single outline, which people drew around the part to leave out. */
  outlineInCamera?: Point[];
  magnets: Omit<ScannedMagnet, "cutout">[];
  /** What the magnet finder returned for the scan picture, before blocked areas and hand corrections. */
  magnetsFoundByFinder?: FinderMagnet[];
  /** Finder magnets the user removed by hand, so a rebuild does not bring them back. */
  finderMagnetIdsRemovedByHand?: string[];
}

interface SavedPicture {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

interface SavedPictures {
  scannedDoorPicture: SavedPicture;
  sharpDoorPicture: SavedPicture;
}

type ScreenName = "setup" | "scan" | "layout" | "guide";

const video = document.createElement("video");
video.playsInline = true;
video.muted = true;
const cameraFrameCanvas = document.createElement("canvas");

let currentScreen: ScreenName = "setup";
let cornersInCamera: Point[] = [];
let doorView: DoorView | null = null;
let scannedDoorPicture: ImageData | null = null;
let sharpDoorPicture: ImageData | null = null;
let magnets: ScannedMagnet[] = [];
let nextMagnetNumber = 1;
let chosenTargets: Map<string, Rect> | null = null;
let chosenStyle: LayoutStyle | null = null;
let activeCameraId: string | undefined;
/** Blocked areas the user dragged on the scan screen (a handle, a non-magnetic panel), in door coordinates. */
let blockedAreasDrawnByHand: Rect[] = [];
/**
 * Outlines clicked on the camera picture after the four corners, each drawn around a part of
 * the door to leave out (the handle, a non-magnetic panel). Any number of outlines, any number
 * of points each. New points go to the last outline; one with fewer than three points is unfinished.
 */
let leftOutOutlinesInCamera: Point[][] = [];
/** What those outlines enclose, as rectangles in door coordinates. */
let areasInsideLeftOutOutlines: Rect[] = [];

/** Every part of the door where no magnet can go. */
function everyBlockedArea(): Rect[] {
  return [...areasInsideLeftOutOutlines, ...blockedAreasDrawnByHand];
}

function workOutAreasInsideLeftOutOutlines(): void {
  const view = doorView!;
  const onTheDoor = leftOutOutlinesInCamera
    .filter((outline) => outline.length >= 3)
    .map((outline) => outline.map((point) => cameraPointToDoor(view, point)));
  areasInsideLeftOutOutlines = rectsInsideOutlines(onTheDoor, view.doorWidth, view.doorHeight, 8);
}
let microphoneListener: MicrophoneListener | null = null;
/** A magnet as the finder found it, with an id that stays the same for as long as this scan is used. */
type FinderMagnet = FoundMagnet & { id: string };
/** What the magnet finder returned for the current scan picture, in door coordinates. */
let magnetsFoundByFinder: FinderMagnet[] = [];
let finderMagnetIdsRemovedByHand = new Set<string>();
/** Every magnet made from the current scan, also those now inside a no-magnet area, so one that comes back keeps its name. */
let knownMagnetsById = new Map<string, ScannedMagnet>();

function saveState(): void {
  const state: SavedState = {
    screen: currentScreen,
    cornersInCamera,
    cameraId: activeCameraId,
    nextMagnetNumber,
    chosenStyle,
    blockedAreas: blockedAreasDrawnByHand,
    leftOutOutlinesInCamera,
    magnets: magnets.map(({ cutout: _cutout, ...rest }) => rest),
    magnetsFoundByFinder,
    finderMagnetIdsRemovedByHand: [...finderMagnetIdsRemovedByHand],
  };
  void saveRecord("state", state);
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`The page is missing the element #${id}`);
  return found as T;
}

function showError(problem: unknown): void {
  const banner = element<HTMLParagraphElement>("error");
  banner.textContent = problem instanceof Error ? problem.message : String(problem);
  banner.hidden = false;
  console.error(problem);
}
window.addEventListener("error", (event) => showError(event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => showError(event.reason));

function showScreen(name: ScreenName): void {
  currentScreen = name;
  element("error").hidden = true;
  for (const screen of ["setup", "scan", "layout", "guide"] as ScreenName[]) {
    element(`screen-${screen}`).hidden = screen !== name;
    const step = document.querySelector(`#steps [data-step="${screen}"]`)!;
    step.classList.toggle("current", screen === name);
    if (screen === name) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  }
  if (name !== "guide") {
    window.speechSynthesis?.cancel();
    stopAirPodsControls();
    microphoneListener?.stop();
    microphoneListener = null;
  }
  if (name === "setup") drawCameraViewLoop();
  if (name === "scan" && scannedDoorPicture) {
    drawScanScreen();
    void fillModelChoice();
  }
  if (name === "layout") drawLayoutChoices();
  if (name === "guide") void runGuide();
  saveState();
}
document.querySelectorAll<HTMLButtonElement>("[data-go]").forEach((button) => {
  button.addEventListener("click", () => showScreen(button.dataset.go as ScreenName));
});

// ---------------------------------------------------------------- camera

/** Starts the camera. Returns false when the camera asked for was not there and another one is showing. */
async function startCamera(deviceId?: string): Promise<boolean> {
  (video.srcObject as MediaStream | null)?.getTracks().forEach((track) => track.stop());
  // The iPhone gives up to 1920 x 1440; asking for that much gets the most detail any camera offers.
  let gotAnotherCamera = false;
  const askFor = (id?: string) =>
    navigator.mediaDevices.getUserMedia({ video: { deviceId: id ? { exact: id } : undefined, width: { ideal: 1920 }, height: { ideal: 1440 } } });
  let stream: MediaStream;
  try {
    stream = await askFor(deviceId);
  } catch (cause) {
    const name = (cause as Error).name;
    if (deviceId && (name === "OverconstrainedError" || name === "NotFoundError")) {
      // The camera used last time is not there (for example the phone is not connected). Use any camera, and say so.
      stream = await askFor();
      gotAnotherCamera = true;
      showError(new Error("The camera used last time was not found, so another camera is showing. Pick the right one in the Camera list, then drag the corners back onto the door if needed."));
    } else {
      throw new Error(`The camera could not be opened (${(cause as Error).message}). Allow camera access for this page, then reload it.`, { cause });
    }
  }
  video.srcObject = stream;
  await video.play();
  const cameras = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "videoinput");
  const choice = element<HTMLSelectElement>("camera-choice");
  const activeId = stream.getVideoTracks()[0].getSettings().deviceId;
  activeCameraId = activeId;
  choice.replaceChildren(...cameras.map((camera) => new Option(camera.label || "Camera", camera.deviceId, false, camera.deviceId === activeId)));
  return !gotAnotherCamera;
}

/** True while the camera delivers live pictures; false when its stream ended or has not started. */
function cameraHasAPicture(): boolean {
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  return video.videoWidth > 0 && !!track && track.readyState === "live";
}

function grabCameraFrame(): ImageData {
  if (video.videoWidth === 0) throw new Error("The camera is not delivering a picture yet.");
  cameraFrameCanvas.width = video.videoWidth;
  cameraFrameCanvas.height = video.videoHeight;
  const context = cameraFrameCanvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(video, 0, 0);
  return context.getImageData(0, 0, video.videoWidth, video.videoHeight);
}

// ---------------------------------------------------------------- screen 1: set up

const CORNER_NAMES = ["top-left", "top-right", "bottom-right", "bottom-left"];

function drawCameraViewLoop(): void {
  if (currentScreen !== "setup") return;
  const canvas = element<HTMLCanvasElement>("camera-view");
  if (video.videoWidth > 0) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(video, 0, 0);
    fitPictureOnScreen(canvas);
    const lineWidth = Math.max(2, canvas.width / 400);
    context.lineWidth = lineWidth;
    context.strokeStyle = "#f2c744";
    context.fillStyle = "#f2c744";
    context.font = `${lineWidth * 9}px sans-serif`;
    context.beginPath();
    cornersInCamera.forEach((corner, i) => (i === 0 ? context.moveTo(corner.x, corner.y) : context.lineTo(corner.x, corner.y)));
    if (cornersInCamera.length === 4) context.closePath();
    context.stroke();
    for (const outline of leftOutOutlinesInCamera) {
      context.strokeStyle = "#e0564f";
      context.beginPath();
      outline.forEach((point, i) => (i === 0 ? context.moveTo(point.x, point.y) : context.lineTo(point.x, point.y)));
      if (outline.length >= 3) {
        context.closePath();
        context.fillStyle = "rgba(224, 86, 79, 0.35)";
        context.fill();
      }
      context.stroke();
      context.fillStyle = "#e0564f";
      for (const point of outline) {
        context.beginPath();
        context.arc(point.x, point.y, lineWidth * 2.5, 0, Math.PI * 2);
        context.fill();
      }
    }
    context.fillStyle = "#f2c744";
    cornersInCamera.forEach((corner, i) => {
      context.beginPath();
      context.arc(corner.x, corner.y, lineWidth * 3, 0, Math.PI * 2);
      context.fill();
      context.fillText(CORNER_NAMES[i], corner.x + lineWidth * 5, corner.y - lineWidth * 5);
    });
  }
  element("corner-count").textContent = setUpPrompt();
  // An outline of one or two points does not enclose anything yet.
  const anOutlineIsUnfinished = leftOutOutlinesInCamera.some((outline) => outline.length === 1 || outline.length === 2);
  element<HTMLButtonElement>("to-scan").disabled = cornersInCamera.length < 4 || anOutlineIsUnfinished;
  element("clear-outline").hidden = leftOutOutlinesInCamera.length === 0;
  element("remove-last-point").hidden = cornersInCamera.length === 0;
  element("to-scan").textContent = scannedDoorPicture ? "Next: back to the magnets" : "Next: scan the magnets";
  element("new-outline").hidden = (leftOutOutlinesInCamera.at(-1)?.length ?? 0) < 3;
  // With no corners there is nothing to clear, so the button is not shown at all.
  element("reset-corners").hidden = cornersInCamera.length === 0;
  requestAnimationFrame(drawCameraViewLoop);
}

function setUpPrompt(): string {
  if (cornersInCamera.length < 4) {
    return `Click on the picture below: the ${CORNER_NAMES[cornersInCamera.length]} corner of the whole door area (corner ${cornersInCamera.length + 1} of 4).`;
  }
  const currentOutline = leftOutOutlinesInCamera.at(-1);
  if (!currentOutline) {
    return "All four corners are set. Press “Next”. Or mark a no-magnet area, such as the handle: click around it, point by point. You can drag any dot to move it.";
  }
  if (currentOutline.length < 3) {
    return `This no-magnet area has ${currentOutline.length} point${currentOutline.length === 1 ? "" : "s"}. Add ${3 - currentOutline.length} more, or press “Remove last point” (or Backspace). Next waits until then.`;
  }
  const finished = leftOutOutlinesInCamera.filter((outline) => outline.length >= 3).length;
  return `${finished} no-magnet area${finished === 1 ? "" : "s"} (red). Click to add a point to the last one, press “Start another area”, or press “Next”. Drag any dot to move it.`;
}

/**
 * Shows a picture as large as it can be without running past the bottom of the window or the
 * side of its column, keeping its shape. An upright iPhone picture is taller than it is wide, so
 * without this its lower half (where the magnets are) ended up below the window.
 */
function fitPictureOnScreen(canvas: HTMLCanvasElement): void {
  const column = canvas.parentElement!;
  const topOnPage = canvas.getBoundingClientRect().top + window.scrollY;
  const spaceBelow = window.innerHeight - topOnPage - 16;
  const spaceAcross = column.clientWidth;
  const scale = Math.min(spaceAcross / canvas.width, Math.max(200, spaceBelow) / canvas.height);
  canvas.style.width = `${Math.floor(canvas.width * scale)}px`;
  canvas.style.height = `${Math.floor(canvas.height * scale)}px`;
}

/** Where a click landed, in the canvas's own pixels (the canvas is shown smaller than it is). */
function pointInCanvas(canvas: HTMLCanvasElement, event: MouseEvent): Point {
  const shown = canvas.getBoundingClientRect();
  if (shown.width === 0 || shown.height === 0) throw new Error("The picture is not showing (the window may be too narrow), so the click could not be placed.");
  // A drag can end outside the picture; the point stays on its edge.
  const x = ((event.clientX - shown.left) * canvas.width) / shown.width;
  const y = ((event.clientY - shown.top) * canvas.height) / shown.height;
  return { x: Math.min(canvas.width, Math.max(0, x)), y: Math.min(canvas.height, Math.max(0, y)) };
}

{
  const canvas = element<HTMLCanvasElement>("camera-view");
  /** The corner or outline point being dragged, if the press landed on a dot. */
  let dotBeingDragged: Point | null = null;
  let pressIsDown = false;

  canvas.addEventListener("pointerdown", (event) => {
    const pressedAt = pointInCanvas(canvas, event);
    // A dot can be grabbed from within 16 screen pixels, whatever size the picture is shown at.
    const reach = (16 * canvas.width) / canvas.getBoundingClientRect().width;
    dotBeingDragged = null;
    for (const dot of [...cornersInCamera, ...leftOutOutlinesInCamera.flat()]) {
      const distance = distanceBetween(dot, pressedAt);
      if (distance <= reach && (!dotBeingDragged || distance < distanceBetween(dotBeingDragged, pressedAt))) dotBeingDragged = dot;
    }
    pressIsDown = true;
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!dotBeingDragged) return;
    const at = pointInCanvas(canvas, event);
    dotBeingDragged.x = at.x;
    dotBeingDragged.y = at.y;
  });
  canvas.addEventListener("pointerup", (event) => {
    if (!pressIsDown) return;
    pressIsDown = false;
    if (dotBeingDragged) {
      dotBeingDragged = null; // a press on a dot moves it and never adds a new point
    } else {
      // Before the camera shows a picture the canvas has a placeholder size, so a click would land in the wrong place.
      if (video.videoWidth === 0) return;
      // The first four clicks are the corners; clicks after that add points to the last outline.
      const clicked = pointInCanvas(canvas, event);
      if (cornersInCamera.length < 4) {
        cornersInCamera.push(clicked);
      } else {
        if (leftOutOutlinesInCamera.length === 0) leftOutOutlinesInCamera.push([]);
        leftOutOutlinesInCamera.at(-1)!.push(clicked);
      }
    }
    saveState();
  });
}
/** Takes back the last click on the set-up picture: an outline point, or else the last corner. */
function removeLastPoint(): void {
  const lastOutline = leftOutOutlinesInCamera.at(-1);
  if (lastOutline && lastOutline.length > 0) {
    lastOutline.pop();
    if (lastOutline.length === 0) leftOutOutlinesInCamera.pop();
  } else {
    cornersInCamera.pop();
  }
  saveState();
}
element("remove-last-point").addEventListener("click", removeLastPoint);
window.addEventListener("keydown", (event) => {
  if (currentScreen === "setup" && event.code === "Backspace" && !(event.target instanceof HTMLInputElement)) {
    event.preventDefault();
    removeLastPoint();
  }
});
element("new-outline").addEventListener("click", () => {
  leftOutOutlinesInCamera.push([]);
  saveState();
});
// Outlines are clicked on the camera picture, so new corners or a new camera make them meaningless.
// No-magnet areas drawn on the scan are door positions and stay valid.
element("reset-corners").addEventListener("click", () => {
  cornersInCamera = [];
  leftOutOutlinesInCamera = [];
  areasInsideLeftOutOutlines = [];
  saveState(); // without this, the old corners came back on the next page reload
});
element("clear-outline").addEventListener("click", () => {
  leftOutOutlinesInCamera = [];
  areasInsideLeftOutOutlines = [];
  saveState();
});
element<HTMLSelectElement>("camera-choice").addEventListener("change", (event) => {
  // Another camera sees the door from somewhere else, so the corners must be clicked again.
  if (cornersInCamera.length > 0 && !confirm("Switch camera? The corners and no-magnet areas will have to be clicked again.")) {
    (event.currentTarget as HTMLSelectElement).value = activeCameraId ?? "";
    return;
  }
  cornersInCamera = [];
  leftOutOutlinesInCamera = [];
  areasInsideLeftOutOutlines = [];
  saveState();
  void startCamera((event.currentTarget as HTMLSelectElement).value);
});
element("to-scan").addEventListener("click", () => {
  if (cornersInCamera.length !== 4) throw new Error("Click the four corners of the door first.");
  if (scannedDoorPicture) {
    // There is a scan already, so these corners re-align the camera with the same door (for example
    // after the phone was moved). The door keeps the scan's size, so every magnet position stays valid.
    doorView = doorViewFromCorners(cornersInCamera, DOOR_LONGEST_SIDE_IN_PIXELS, { width: scannedDoorPicture.width, height: scannedDoorPicture.height });
    workOutAreasInsideLeftOutOutlines();
    showScreen("scan");
    rebuildMagnetList(); // no-magnet areas may have been added or removed on the set-up screen
    void fillModelChoice();
    return;
  }
  doorView = doorViewFromCorners(cornersInCamera, DOOR_LONGEST_SIDE_IN_PIXELS);
  workOutAreasInsideLeftOutOutlines();
  showScreen("scan");
  void takeScanPicture();
  void fillModelChoice();
});

// ---------------------------------------------------------------- screen 2: scan


let finderIsBusy = false;
/** Boxes the user drew and then removed again, so a rebuild does not bring them back. */
let removedDrawnIds = new Set<string>();
/** Why the last scan failed, shown on the scan screen until the next scan. */
let scanProblem: string | null = null;
/** Counts scans, so a result that arrives after a newer scan started is thrown away. */
let latestScanNumber = 0;

/** True when the user has fixed boxes or typed or fetched names, which a new scan would throw away. */
function scanHasWorkInIt(): boolean {
  return finderMagnetIdsRemovedByHand.size > 0 || magnets.some((magnet) => magnet.id.startsWith("drawn-") || !hasColourName(magnet));
}

function hasColourName(magnet: ScannedMagnet): boolean {
  return magnet.name === `the ${colourWord(magnet.colour)} magnet`;
}

async function takeScanPicture(): Promise<void> {
  const scanNumber = ++latestScanNumber;
  const frame = grabCameraFrame();
  scannedDoorPicture = flattenCameraFrame(frame, doorView!);
  sharpDoorPicture = flattenCameraFrame(frame, doorView!, CUTOUT_DETAIL_SCALE);
  const asSaved = (picture: ImageData): SavedPicture => ({ width: picture.width, height: picture.height, data: picture.data });
  const pictures: SavedPictures = { scannedDoorPicture: asSaved(scannedDoorPicture), sharpDoorPicture: asSaved(sharpDoorPicture) };
  void saveRecord("pictures", pictures);

  magnets = [];
  magnetsFoundByFinder = [];
  finderMagnetIdsRemovedByHand = new Set();
  knownMagnetsById = new Map();
  removedDrawnIds = new Set();
  scanProblem = null;
  finderIsBusy = true;
  scanStartedAt = performance.now();
  drawScanScreen();
  const countSeconds = setInterval(() => {
    if (!finderIsBusy || scanNumber !== latestScanNumber) clearInterval(countSeconds);
    else element("scan-summary").textContent = `Looking for magnets. This takes about 45 seconds (${Math.round((performance.now() - scanStartedAt) / 1000)} so far)…`;
  }, 1000);
  try {
    // The sharp picture gives the finder three times the detail of the working picture.
    const sharpCanvas = document.createElement("canvas");
    sharpCanvas.width = sharpDoorPicture.width;
    sharpCanvas.height = sharpDoorPicture.height;
    sharpCanvas.getContext("2d")!.putImageData(sharpDoorPicture, 0, 0);
    const { magnets: found } = await findMagnetsInPicture(sharpCanvas);
    if (scanNumber !== latestScanNumber) return; // a newer scan has started; this result is for an old picture
    const toDoor = (value: number) => value / CUTOUT_DETAIL_SCALE;
    magnetsFoundByFinder = found.map(({ box, outline }, index) => ({
      id: `found-${scanNumber}-${index}`,
      box: { x: toDoor(box.x), y: toDoor(box.y), width: toDoor(box.width), height: toDoor(box.height) },
      outline: outline.map((point) => ({ x: toDoor(point.x), y: toDoor(point.y) })),
    }));
  } catch (problem) {
    if (scanNumber !== latestScanNumber) return;
    scanProblem = "The scan did not work (see the red message at the top). Press “Take a new picture” to try again.";
    throw problem;
  } finally {
    if (scanNumber === latestScanNumber) {
      finderIsBusy = false;
      drawScanScreen();
    }
  }
  rebuildMagnetList();
}

/**
 * The magnets to work with: the finder's magnets, minus those the user removed and those that lie
 * mostly in a blocked area, plus the boxes the user drew. A magnet that was already in the list
 * keeps its name and where it is now, so changing a blocked area loses no work.
 */
function rebuildMagnetList(): void {
  const mostlyBlocked = (box: Rect) => {
    const blockedArea = everyBlockedArea().reduce((sum, blocked) => sum + overlapArea(box, blocked), 0);
    return blockedArea > 0.5 * box.width * box.height;
  };
  for (const magnet of magnets) knownMagnetsById.set(magnet.id, magnet);
  const fromFinder = magnetsFoundByFinder
    .filter((found) => !finderMagnetIdsRemovedByHand.has(found.id) && !mostlyBlocked(found.box))
    .map((found) => knownMagnetsById.get(found.id) ?? magnetFromBox(found.box, found.id, found.outline));
  const drawnByHand = [...knownMagnetsById.values()].filter((magnet) => magnet.id.startsWith("drawn-") && !mostlyBlocked(magnet.box) && !removedDrawnIds.has(magnet.id));
  magnets = [...fromFinder, ...drawnByHand];
  for (const magnet of magnets) knownMagnetsById.set(magnet.id, magnet);
  drawScanScreen();
}

/** @param outline the magnet's exact shape when the finder gave one; its colour is measured inside it. */
function magnetFromBox(box: Rect, id: string, outline?: Point[]): ScannedMagnet {
  let colours = coloursInsideRect(scannedDoorPicture!, box);
  if (outline && outline.length >= 3) {
    const left = Math.max(0, Math.floor(box.x));
    const top = Math.max(0, Math.floor(box.y));
    const width = scannedDoorPicture!.width;
    const right = Math.min(width, Math.ceil(box.x + box.width));
    // coloursInsideRect lists pixels row by row, so each colour's position can be recovered from its index.
    const insideOutline = colours.filter((_, index) => {
      const across = right - left;
      return pointIsInsideOutline({ x: left + (index % across) + 0.5, y: top + Math.floor(index / across) + 0.5 }, outline);
    });
    if (insideOutline.length > 0) colours = insideOutline;
  }
  const colour = mainColourOf(colours);
  return {
    id,
    name: `the ${colourWord(colour)} magnet`,
    colour,
    box,
    whereItIsNow: box,
    cutout: cutOutMagnetPicture(box),
  };
}

/** The magnet's own picture, cut from the sharp door picture. */
function cutOutMagnetPicture(box: Rect): HTMLCanvasElement {
  const cutout = document.createElement("canvas");
  cutout.width = Math.max(1, Math.round(box.width * CUTOUT_DETAIL_SCALE));
  cutout.height = Math.max(1, Math.round(box.height * CUTOUT_DETAIL_SCALE));
  cutout.getContext("2d")!.putImageData(sharpDoorPicture!, -Math.round(box.x * CUTOUT_DETAIL_SCALE), -Math.round(box.y * CUTOUT_DETAIL_SCALE));
  return cutout;
}

/** The magnet whose name row or box the pointer or keyboard is on, drawn brighter on both. */
let highlightedMagnetId: string | null = null;

function drawScanPicture(dragInProgress?: Rect): void {
  const canvas = element<HTMLCanvasElement>("scan-view");
  canvas.width = scannedDoorPicture!.width;
  canvas.height = scannedDoorPicture!.height;
  fitPictureOnScreen(canvas);
  const context = canvas.getContext("2d")!;
  context.putImageData(scannedDoorPicture!, 0, 0);
  context.lineWidth = 2;
  context.strokeStyle = "#f2c744";
  for (const magnet of magnets) context.strokeRect(magnet.box.x, magnet.box.y, magnet.box.width, magnet.box.height);
  const highlighted = magnets.find((magnet) => magnet.id === highlightedMagnetId);
  if (highlighted) {
    context.lineWidth = 4;
    context.strokeStyle = "#ffffff";
    context.strokeRect(highlighted.box.x - 2, highlighted.box.y - 2, highlighted.box.width + 4, highlighted.box.height + 4);
    context.lineWidth = 2;
  }
  drawBlockedAreas(context);
  if (dragInProgress) {
    context.strokeStyle = draggingDrawsABlockedArea() ? "#e0564f" : "#f2c744";
    context.strokeRect(dragInProgress.x, dragInProgress.y, dragInProgress.width, dragInProgress.height);
  }
}

function highlightMagnet(id: string | null): void {
  if (id === highlightedMagnetId) return;
  highlightedMagnetId = id;
  drawScanPicture();
  document.querySelectorAll<HTMLLIElement>("#magnet-list li").forEach((row) => row.classList.toggle("highlighted", row.dataset.magnetId === id));
}

let scanStartedAt = 0;

function drawScanScreen(dragInProgress?: Rect): void {
  drawScanPicture(dragInProgress);
  element("scan-summary").textContent = finderIsBusy
    ? `Looking for magnets. This takes about 45 seconds (${Math.round((performance.now() - scanStartedAt) / 1000)} so far)…`
    : scanProblem ?? `Found ${magnets.length} magnet${magnets.length === 1 ? "" : "s"}. Each should have exactly one yellow box.`;
  element<HTMLButtonElement>("to-layout").disabled = finderIsBusy || magnets.length < 2;
  element<HTMLButtonElement>("scan-again").disabled = finderIsBusy;
  element<HTMLButtonElement>("scan-back").disabled = finderIsBusy;
  if (!dragInProgress) {
    drawMagnetList();
    saveState();
  }
}

function drawMagnetList(): void {
  element("magnet-list").replaceChildren(
    ...magnets.map((magnet) => {
      const row = document.createElement("li");
      row.dataset.magnetId = magnet.id;
      row.classList.toggle("highlighted", magnet.id === highlightedMagnetId);
      // Hovering or typing in a row shows which box on the picture it belongs to.
      row.addEventListener("mouseenter", () => highlightMagnet(magnet.id));
      row.addEventListener("focusin", () => highlightMagnet(magnet.id));
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.setAttribute("aria-label", `Name of magnet ${magnets.indexOf(magnet) + 1}`);
      nameInput.value = magnet.name;
      nameInput.addEventListener("input", () => {
        magnet.name = nameInput.value;
        saveState();
      });
      const thumbnail = document.createElement("canvas");
      thumbnail.width = magnet.cutout.width;
      thumbnail.height = magnet.cutout.height;
      thumbnail.getContext("2d")!.drawImage(magnet.cutout, 0, 0);
      row.append(thumbnail, nameInput);
      return row;
    }),
  );
}

function drawBlockedAreas(context: CanvasRenderingContext2D): void {
  context.fillStyle = "rgba(224, 86, 79, 0.35)";
  context.strokeStyle = "#e0564f";
  context.lineWidth = 2;
  for (const blocked of everyBlockedArea()) {
    context.fillRect(blocked.x, blocked.y, blocked.width, blocked.height);
    context.strokeRect(blocked.x, blocked.y, blocked.width, blocked.height);
  }
}

/** A blocked area drawn almost up to the edge of the door is meant to reach it; a thin strip left over would be taken for a magnet. */
function stretchToNearbyDoorEdges(area: Rect): Rect {
  const near = 14;
  const left = area.x < near ? 0 : area.x;
  const top = area.y < near ? 0 : area.y;
  const right = area.x + area.width > doorView!.doorWidth - near ? doorView!.doorWidth : area.x + area.width;
  const bottom = area.y + area.height > doorView!.doorHeight - near ? doorView!.doorHeight : area.y + area.height;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function draggingDrawsABlockedArea(): boolean {
  return element<HTMLInputElement>("draw-blocked-area").checked;
}

/** Blocked areas change which found magnets count, but need no new search. */
function blockedAreasChanged(): void {
  rebuildMagnetList();
}

function rectBetween(first: Point, second: Point): Rect {
  return { x: Math.min(first.x, second.x), y: Math.min(first.y, second.y), width: Math.abs(first.x - second.x), height: Math.abs(first.y - second.y) };
}

{
  const canvas = element<HTMLCanvasElement>("scan-view");
  let dragStart: Point | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    dragStart = pointInCanvas(canvas, event);
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    const at = pointInCanvas(canvas, event);
    if (dragStart) {
      drawScanScreen(rectBetween(dragStart, at));
      return;
    }
    // Pointing at a box highlights its name in the list, and scrolls the list to it.
    const under = magnets.filter((magnet) => rectContainsPoint(magnet.box, at));
    const smallest = under.sort((p, q) => p.box.width * p.box.height - q.box.width * q.box.height)[0];
    if (smallest && smallest.id !== highlightedMagnetId) {
      highlightMagnet(smallest.id);
      document.querySelector(`#magnet-list li[data-magnet-id="${smallest.id}"]`)?.scrollIntoView({ block: "nearest" });
    }
  });
  canvas.addEventListener("pointerup", (event) => {
    if (!dragStart) return;
    const dragged = rectBetween(dragStart, pointInCanvas(canvas, event));
    const start = dragStart;
    dragStart = null;
    const wasADrag = dragged.width > 8 && dragged.height > 8;
    if (draggingDrawsABlockedArea()) {
      if (wasADrag) blockedAreasDrawnByHand.push(stretchToNearbyDoorEdges(dragged));
      else blockedAreasDrawnByHand = blockedAreasDrawnByHand.filter((blocked) => !rectContainsPoint(blocked, start));
      blockedAreasChanged();
      return;
    }
    if (wasADrag) {
      magnets.push(magnetFromBox(dragged, `drawn-${nextMagnetNumber++}`));
    } else {
      // With boxes close together, a click removes only the smallest box under it.
      const under = magnets.filter((magnet) => rectContainsPoint(magnet.box, start));
      const smallest = under.sort((p, q) => p.box.width * p.box.height - q.box.width * q.box.height)[0];
      if (smallest) {
        if (smallest.id.startsWith("found-")) finderMagnetIdsRemovedByHand.add(smallest.id);
        else removedDrawnIds.add(smallest.id);
        magnets = magnets.filter((magnet) => magnet !== smallest);
      }
    }
    drawScanScreen();
  });
}

element("scan-again").addEventListener("click", () => {
  if (scanHasWorkInIt() && !confirm("Take a new picture? Your box fixes and the magnet names will be lost.")) return;
  void takeScanPicture();
});
element("to-layout").addEventListener("click", () => showScreen("layout"));

async function fillModelChoice(): Promise<void> {
  const choice = element<HTMLSelectElement>("model-choice");
  const nameButton = element<HTMLButtonElement>("name-magnets");
  try {
    const models = await listLocalModels();
    choice.replaceChildren(...models.map((model) => new Option(model, model)));
    nameButton.disabled = models.length === 0;
    element("check-models").hidden = models.length > 0;
    element("naming-progress").textContent =
      models.length > 0 ? "The voice uses these names. Without them it says “the blue magnet”, and you may have ten." : "LM Studio has no model loaded. Load one that can read pictures, then press “Check again”.";
  } catch (problem) {
    choice.replaceChildren();
    nameButton.disabled = true;
    element("check-models").hidden = false;
    element("naming-progress").textContent = `${(problem as Error).message} Then press “Check again”. Until then magnets are called by their colour.`;
  }
}
element("check-models").addEventListener("click", () => void fillModelChoice());

let namingShouldStop = false;

element("name-magnets").addEventListener("click", async () => {
  const model = element<HTMLSelectElement>("model-choice").value;
  if (!model) throw new Error("No local model to name the magnets with. Open LM Studio, start its server and load a model that can read images.");
  // Only magnets still called by their colour: names typed or fetched earlier are kept.
  const idsToName = magnets.filter(hasColourName).map((magnet) => magnet.id);
  if (idsToName.length === 0) {
    element("naming-progress").textContent = "Every magnet already has a name. Type over any name to change it.";
    return;
  }
  const button = element<HTMLButtonElement>("name-magnets");
  const stop = element<HTMLButtonElement>("stop-naming");
  button.disabled = true;
  stop.hidden = false;
  namingShouldStop = false;
  try {
    for (let i = 0; i < idsToName.length && !namingShouldStop; i++) {
      // Looked up each time, so a magnet removed meanwhile is skipped and none is named in a stale list.
      const magnet = magnets.find((candidate) => candidate.id === idsToName[i]);
      if (!magnet || !hasColourName(magnet)) continue; // removed, or named by hand meanwhile
      element("naming-progress").textContent = `Naming magnet ${i + 1} of ${idsToName.length}…`;
      const name = await nameMagnetFromPicture(model, magnet.cutout.toDataURL("image/png"));
      if (hasColourName(magnet)) magnet.name = name; // the user may have typed a name while the model was working
      drawMagnetList();
      saveState();
    }
    element("naming-progress").textContent = namingShouldStop
      ? "Stopped. Press the button again to name the rest."
      : "All named. Fix any that are wrong.";
  } finally {
    button.disabled = false;
    stop.hidden = true;
  }
});
element("stop-naming").addEventListener("click", () => (namingShouldStop = true));
element("reconnect-camera").addEventListener("click", async () => {
  const sameCamera = await startCamera(activeCameraId);
  if (!sameCamera && activeGuide && !activeGuide.isPausedNow) {
    // Another camera sees the door from somewhere else, so guiding on it would be nonsense.
    togglePause();
    showError(new Error("The phone's camera is not there, so the guide is paused. Connect the phone, then press Reconnect camera, or go to step 1 to line up this camera."));
  }
});


// ---------------------------------------------------------------- screen 3: layout

/** The door's own colour for the layout previews: the average of the scan picture where there is no magnet. */
function doorColourAsCss(): string {
  const picture = scannedDoorPicture!;
  const covered = [...magnets.map((magnet) => magnet.box), ...everyBlockedArea()];
  let lightness = 0, a = 0, b = 0, count = 0;
  for (let y = 0; y < picture.height; y += 3) {
    for (let x = 0; x < picture.width; x += 3) {
      if (covered.some((rect) => rectContainsPoint(rect, { x, y }))) continue;
      const offset = (y * picture.width + x) * 4;
      const colour = oklabFromRgb(picture.data[offset], picture.data[offset + 1], picture.data[offset + 2]);
      lightness += colour.lightness; a += colour.a; b += colour.b; count++;
    }
  }
  if (count === 0) return "#8a8d91"; // the whole door is covered: a neutral steel grey
  const [red, green, blue] = rgbFromOklab({ lightness: lightness / count, a: a / count, b: b / count });
  return `rgb(${red}, ${green}, ${blue})`;
}

function drawLayoutChoices(): void {
  chosenTargets = null;
  const { doorWidth, doorHeight } = doorView!;
  const cards = LAYOUT_STYLES.map(({ style, title, description }) => {
    const card = document.createElement("button");
    card.className = "layout-choice";
    const heading = document.createElement("b");
    heading.textContent = title;
    const explanation = document.createElement("span");
    let targets: Map<string, Rect>;
    try {
      targets = arrangeForStyle(style);
    } catch (problem) {
      explanation.textContent = (problem as Error).message;
      card.disabled = true;
      card.append(heading, explanation);
      return card;
    }
    explanation.textContent = description;
    const work = document.createElement("span");
    work.className = "work";
    const toMove = magnets.filter((magnet) => distanceBetween(rectCentre(magnet.whereItIsNow), rectCentre(targets.get(magnet.id)!)) > placementToleranceForDoor()).length;
    work.textContent = `${toMove} of ${magnets.length} magnets need to move.`;
    const preview = document.createElement("canvas");
    preview.width = doorWidth;
    preview.height = doorHeight;
    const context = preview.getContext("2d")!;
    context.fillStyle = doorColourAsCss();
    context.fillRect(0, 0, doorWidth, doorHeight);
    drawBlockedAreas(context);
    for (const magnet of magnets) {
      const place = targets.get(magnet.id)!;
      context.drawImage(magnet.cutout, place.x, place.y, place.width, place.height);
    }
    const pictures = document.createElement("div");
    pictures.className = "layout-pictures";
    pictures.append(captioned(gradientPicture(targets), "The gradient"), captioned(preview, "With your magnets"));
    card.append(pictures, heading, explanation, work);
    card.setAttribute("aria-pressed", "false");
    card.addEventListener("click", () => {
      cards.forEach((other) => {
        other.classList.toggle("chosen", other === card);
        other.setAttribute("aria-pressed", String(other === card));
      });
      chosenTargets = targets;
      chosenStyle = style;
      element<HTMLButtonElement>("to-guide").disabled = false;
      element<HTMLButtonElement>("save-plan").disabled = false;
      saveState();
    });
    // A layout chosen earlier (also before a page reload) stays chosen.
    if (style === chosenStyle) {
      card.classList.add("chosen");
      card.setAttribute("aria-pressed", "true");
      chosenTargets = targets;
    }
    return card;
  });
  element<HTMLButtonElement>("to-guide").disabled = chosenTargets === null;
  element<HTMLButtonElement>("save-plan").disabled = chosenTargets === null;
  element("layout-choices").replaceChildren(...cards);
}

/** How close counts as "on its spot"; the same rule the guide uses. */
function placementToleranceForDoor(): number {
  return Math.max(6, Math.max(doorView!.doorWidth, doorView!.doorHeight) * 0.012);
}

function captioned(picture: HTMLCanvasElement, caption: string): HTMLElement {
  const figure = document.createElement("figure");
  const text = document.createElement("figcaption");
  text.textContent = caption;
  figure.append(picture, text);
  return figure;
}

/** The smooth colour gradient a layout amounts to, as a door-sized picture with the blocked areas greyed out. */
function gradientPicture(targets: Map<string, Rect>): HTMLCanvasElement {
  const { doorWidth, doorHeight } = doorView!;
  const columns = 48;
  const rows = Math.max(1, Math.round((columns * doorHeight) / doorWidth));
  const colours = gradientFromPlacedMagnets(
    magnets.map((magnet) => ({ centre: rectCentre(targets.get(magnet.id)!), colour: magnet.colour })),
    doorWidth,
    doorHeight,
    columns,
    rows,
  );
  const coarse = document.createElement("canvas");
  coarse.width = columns;
  coarse.height = rows;
  const pixels = new ImageData(columns, rows);
  colours.forEach((colour, i) => pixels.data.set([...rgbFromOklab(colour), 255], i * 4));
  coarse.getContext("2d")!.putImageData(pixels, 0, 0);

  const picture = document.createElement("canvas");
  picture.width = doorWidth;
  picture.height = doorHeight;
  const context = picture.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(coarse, 0, 0, doorWidth, doorHeight); // the browser smooths the coarse grid as it enlarges it
  context.fillStyle = "#2a2d33";
  for (const blocked of everyBlockedArea()) context.fillRect(blocked.x, blocked.y, blocked.width, blocked.height);
  return picture;
}

function arrangeForStyle(style: LayoutStyle): Map<string, Rect> {
  return arrangeMagnets(
    magnets.map((magnet) => ({ id: magnet.id, name: magnet.name, colour: magnet.colour, width: magnet.box.width, height: magnet.box.height })),
    doorView!.doorWidth,
    doorView!.doorHeight,
    style,
    GAP_BETWEEN_MAGNETS_IN_DOOR_PIXELS,
    everyBlockedArea(),
  );
}

element("to-guide").addEventListener("click", () => showScreen("guide"));

/** The chosen layout drawn sharp, with each magnet's own picture on its spot, saved as an image file. */
element("save-plan").addEventListener("click", () => {
  if (!chosenTargets) throw new Error("Choose a layout first.");
  const scale = CUTOUT_DETAIL_SCALE;
  const plan = document.createElement("canvas");
  plan.width = doorView!.doorWidth * scale;
  plan.height = doorView!.doorHeight * scale;
  const context = plan.getContext("2d")!;
  context.fillStyle = doorColourAsCss();
  context.fillRect(0, 0, plan.width, plan.height);
  context.fillStyle = "#2a2d33";
  for (const blocked of everyBlockedArea()) context.fillRect(blocked.x * scale, blocked.y * scale, blocked.width * scale, blocked.height * scale);
  for (const magnet of magnets) {
    const place = chosenTargets.get(magnet.id)!;
    context.drawImage(magnet.cutout, place.x * scale, place.y * scale, place.width * scale, place.height * scale);
  }
  const link = document.createElement("a");
  link.download = "fridge-plan.png";
  link.href = plan.toDataURL("image/png");
  link.click();
});

// ---------------------------------------------------------------- screen 4: guide

let handTracker: HandTracker | null = null;
let activeGuide: Guide | null = null;

async function runGuide(): Promise<void> {
  const view = doorView!;
  const guidedMagnets = magnets.map((magnet) => ({
    id: magnet.id,
    name: magnet.name,
    colourName: colourWord(magnet.colour),
    current: magnet.whereItIsNow,
    target: chosenTargets!.get(magnet.id)!,
    scannedAt: magnet.box,
  }));
  const guide = new Guide(guidedMagnets, view.doorWidth, view.doorHeight, scannedDoorPicture!, everyBlockedArea());
  activeGuide = guide;
  const voice = new Voice();
  activeVoice = voice;
  voice.setMuted(voiceIsMutedByChoice());
  showGuideControls();
  element("finished-panel").hidden = true;
  startAirPodsControls();
  element("instruction").textContent = "Loading hand tracking…";
  handTracker ??= await startHandTracker();

  element("listening").textContent = "Starting to listen…";
  microphoneListener?.stop();
  microphoneListener = null;
  try {
    const listener = await listenForCommandsOnMicrophone(
      (command) => guide.hearCommand(command),
      (heardText) => (element("heard").textContent = `Last heard: "${heardText.replace(/\[unk\]/g, "…")}"`),
    );
    if (currentScreen !== "guide" || activeGuide !== guide) {
      listener.stop();
      return;
    }
    microphoneListener = listener;
    element("listening").textContent = `Listening on ${listener.microphoneName}.`;
  } catch (problem) {
    // Guiding still works without spoken commands (space bar and button), so carry on, but say so.
    element("listening").textContent = "Not listening: spoken commands are off.";
    showError(problem);
  }

  const canvas = element<HTMLCanvasElement>("guide-view");
  canvas.width = view.doorWidth;
  canvas.height = view.doorHeight;
  fitPictureOnScreen(canvas);
  const context = canvas.getContext("2d")!;
  let lastCheckAt = 0;
  let latest: GuideOutput | null = null;

  let lastPictureAt = performance.now();
  let saidTheCameraStopped = false;
  const drawFrame = (now: number) => {
    if (currentScreen !== "guide" || activeGuide !== guide) return;
    if (!cameraHasAPicture()) {
      // The camera dropped out (phone locked, moved away, disconnected). Keep waiting, and say so once.
      element("instruction").textContent = "Waiting for the camera picture…";
      if (!saidTheCameraStopped && now - lastPictureAt > 3000) {
        voice.sayNow("The camera stopped. Check the phone.", now);
        saidTheCameraStopped = true;
        element("reconnect-camera").hidden = false;
      }
      requestAnimationFrame(drawFrame);
      return;
    }
    lastPictureAt = now;
    if (saidTheCameraStopped) {
      saidTheCameraStopped = false;
      element("reconnect-camera").hidden = true;
    }
    const doorPicture = flattenCameraFrame(grabCameraFrame(), view);
    const hands = handTracker!.findHandsInCameraFrame(video, now).map((hand) => hand.map((point) => cameraPointToDoor(view, point)));

    if (now - lastCheckAt >= MILLISECONDS_BETWEEN_GUIDE_CHECKS) {
      lastCheckAt = now;
      latest = guide.step({ picture: doorPicture, hands, nowMilliseconds: now });
      // Remember every move the guide has accepted, so a reload carries on from here.
      let aMagnetMoved = false;
      for (const guided of guidedMagnets) {
        const magnet = magnets.find((candidate) => candidate.id === guided.id);
        if (magnet && guided.current !== magnet.whereItIsNow) {
          magnet.whereItIsNow = guided.current;
          aMagnetMoved = true;
        }
      }
      if (aMagnetMoved) saveState();
      element("instruction").textContent = latest.instruction;
      element("progress").textContent = `${latest.placedCount} of ${magnets.length} magnets are on their spot.`;
      if (latest.reply) {
        voice.sayNow(latest.reply, now);
        // Also on screen, for when the voice is muted or the room is noisy.
        element("last-reply").textContent = latest.reply;
      }
      if (!guide.isPausedNow) voice.say(latest.instruction, now, latest.isDirection);
      showGuideControls();
    }

    fitPictureOnScreen(canvas);
    context.putImageData(doorPicture, 0, 0);
    if (latest) drawGuideMarks(context, latest, hands);
    if (latest?.finished) showFinished(doorPicture);
    else requestAnimationFrame(drawFrame);
  };
  requestAnimationFrame(drawFrame);
}

function drawGuideMarks(context: CanvasRenderingContext2D, output: GuideOutput, hands: Point[][]): void {
  context.lineWidth = 3;
  if (output.putDownAt) {
    const cutout = magnets.find((magnet) => magnet.id === output.magnetId)?.cutout;
    if (cutout) {
      context.globalAlpha = 0.35;
      context.drawImage(cutout, output.putDownAt.x, output.putDownAt.y, output.putDownAt.width, output.putDownAt.height);
      context.globalAlpha = 1;
    }
    context.setLineDash([8, 6]);
    context.strokeStyle = "#58c98b";
    context.strokeRect(output.putDownAt.x, output.putDownAt.y, output.putDownAt.width, output.putDownAt.height);
    context.setLineDash([]);
  }
  // Spots a whole-door check found still empty or wrong.
  context.strokeStyle = "#e0564f";
  context.lineWidth = 2;
  for (const spot of output.stillToFix) context.strokeRect(spot.x, spot.y, spot.width, spot.height);
  context.lineWidth = 3;
  if (output.pickUpFrom) {
    context.strokeStyle = "#f2c744";
    context.strokeRect(output.pickUpFrom.x - 3, output.pickUpFrom.y - 3, output.pickUpFrom.width + 6, output.pickUpFrom.height + 6);
  }
  context.fillStyle = "#ffffff";
  for (const hand of hands) {
    context.beginPath();
    context.arc((hand[THUMB_TIP].x + hand[INDEX_FINGER_TIP].x) / 2, (hand[THUMB_TIP].y + hand[INDEX_FINGER_TIP].y) / 2, 5, 0, Math.PI * 2);
    context.fill();
  }
}

let activeVoice: Voice | null = null;

/** The end of a session: the door as scanned next to the door as it is now, and a way to keep the picture. */
function showFinished(doorNow: ImageData): void {
  const draw = (id: string, picture: ImageData) => {
    const canvas = element<HTMLCanvasElement>(id);
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.getContext("2d")!.putImageData(picture, 0, 0);
  };
  draw("before-picture", scannedDoorPicture!);
  draw("after-picture", doorNow);
  element("finished-panel").hidden = false;
  stopAirPodsControls();
}
element("save-after-picture").addEventListener("click", () => {
  const link = document.createElement("a");
  link.download = "fridge-after.png";
  link.href = element<HTMLCanvasElement>("after-picture").toDataURL("image/png");
  link.click();
});

/**
 * AirPods (and other headphones) send their stem presses to whatever the browser is playing.
 * Speech does not count as playing, so a silent sound loops while the guide runs; the browser
 * then hands the presses to this page. One press pauses or carries on, two presses mean
 * "it is on its spot, next".
 */
let silentLoop: HTMLAudioElement | null = null;

function startAirPodsControls(): void {
  if (!("mediaSession" in navigator)) return;
  silentLoop ??= Object.assign(new Audio(silentSoundAsDataUrl()), { loop: true, volume: 0.01 });
  element("headphones-status").textContent = "";
  void silentLoop.play().catch((problem) => {
    element("headphones-status").textContent = `The AirPods stem controls are off: the browser would not start the silent sound they need (${(problem as Error).message}).`;
  });
  navigator.mediaSession.metadata = new MediaMetadata({ title: "Magnet guide" });
  const togglePauseFromHeadphones = () => {
    togglePause();
    // Keep the silent sound playing either way, so the next press reaches this page too.
    void silentLoop?.play();
  };
  navigator.mediaSession.setActionHandler("play", togglePauseFromHeadphones);
  navigator.mediaSession.setActionHandler("pause", togglePauseFromHeadphones);
  navigator.mediaSession.setActionHandler("nexttrack", () => {
    if (!activeGuide?.isPausedNow) activeGuide?.confirmCurrentMoveByHand();
  });
}

function stopAirPodsControls(): void {
  silentLoop?.pause();
  if (!("mediaSession" in navigator)) return;
  for (const action of ["play", "pause", "nexttrack"] as MediaSessionAction[]) navigator.mediaSession.setActionHandler(action, null);
}

/** One second of silence as a WAV file. */
function silentSoundAsDataUrl(): string {
  const sampleRate = 8000;
  const samples = sampleRate;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // plain samples
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true); // 8 bits per sample
  text(36, "data");
  view.setUint32(40, samples, true);
  bytes.fill(128, 44); // 128 is silence for 8-bit sound
  return `data:audio/wav;base64,${btoa(String.fromCharCode(...bytes))}`;
}

/** Muting is remembered in this browser, so a muted voice stays muted after a reload. */
function voiceIsMutedByChoice(): boolean {
  try {
    return localStorage.getItem("magnet-gradient-voice-muted") === "yes";
  } catch {
    return false;
  }
}

function toggleMute(): void {
  if (!activeVoice) return;
  const muted = !activeVoice.isMuted;
  activeVoice.setMuted(muted);
  try {
    localStorage.setItem("magnet-gradient-voice-muted", muted ? "yes" : "no");
  } catch {
    // Remembering is a convenience; without storage the choice simply lasts until the page closes.
  }
  showGuideControls();
}

function togglePause(): void {
  if (!activeGuide) return;
  activeGuide.hearCommand(activeGuide.isPausedNow ? "continue" : "pause");
  if (activeGuide.isPausedNow) activeVoice?.stopTalking();
  showGuideControls();
}

function showGuideControls(): void {
  element("mute-voice").textContent = activeVoice?.isMuted ? "Unmute voice (M)" : "Mute voice (M)";
  element("pause-guide").textContent = activeGuide?.isPausedNow ? "Continue (P)" : "Pause (P)";
}

element("check-door").addEventListener("click", (event) => {
  (event.currentTarget as HTMLButtonElement).blur();
  activeGuide?.hearCommand("check");
});
element("mute-voice").addEventListener("click", (event) => {
  (event.currentTarget as HTMLButtonElement).blur();
  toggleMute();
});
element("pause-guide").addEventListener("click", (event) => {
  (event.currentTarget as HTMLButtonElement).blur();
  togglePause();
});
// Nothing keeps talking from a tab that is not being looked at.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) window.speechSynthesis?.cancel();
});

element("confirm-by-hand").addEventListener("click", (event) => {
  // Drop focus so a later press of the space bar does not also press this button.
  (event.currentTarget as HTMLButtonElement).blur();
  activeGuide?.confirmCurrentMoveByHand();
});
window.addEventListener("keydown", (event) => {
  if (currentScreen !== "guide" || event.target instanceof HTMLInputElement) return;
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return; // Cmd+C, Cmd+P and a held key are not commands
  if (event.code === "Space") {
    event.preventDefault();
    if (!activeGuide?.isPausedNow) activeGuide?.confirmCurrentMoveByHand();
  } else if (event.code === "KeyM") {
    toggleMute();
  } else if (event.code === "KeyP") {
    togglePause();
  } else if (event.code === "KeyC") {
    activeGuide?.hearCommand("check");
  }
});

// ---------------------------------------------------------------- start

element("start-over").addEventListener("click", async () => {
  if (!confirm("Start over? This forgets the corners, the scan, the names and how far you got.")) return;
  await clearSavedSession();
  location.reload();
});

/**
 * The first version gave magnets ids like "magnet-12" and its finder results had none. The finder
 * results now have ids from their order; each old magnet takes the id of the finder result with the
 * same box, a magnet with no such result was drawn by hand, and a finder result with no magnet was
 * removed by hand.
 */
function giveFirstVersionMagnetsStableIds(savedMagnets: Omit<ScannedMagnet, "cutout">[]): void {
  const sameBox = (a: Rect, b: Rect) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.width - b.width) + Math.abs(a.height - b.height) < 0.01;
  const matched = new Set<string>();
  for (const saved of savedMagnets) {
    if (!saved.id.startsWith("magnet-")) continue;
    const found = magnetsFoundByFinder.find((candidate) => !matched.has(candidate.id) && sameBox(candidate.box, saved.box));
    if (found) {
      saved.id = found.id;
      matched.add(found.id);
    } else {
      saved.id = `drawn-${nextMagnetNumber++}`;
    }
  }
  for (const found of magnetsFoundByFinder) if (!matched.has(found.id)) finderMagnetIdsRemovedByHand.add(found.id);
}

async function startFromSavedSession(): Promise<void> {
  const state = await loadRecord<SavedState>("state");
  const pictures = await loadRecord<SavedPictures>("pictures");
  if (!state) {
    showScreen("setup");
    await startCamera();
    return;
  }
  cornersInCamera = state.cornersInCamera;
  nextMagnetNumber = state.nextMagnetNumber;
  chosenStyle = state.chosenStyle;
  // A session saved before blocked areas existed has none.
  blockedAreasDrawnByHand = state.blockedAreas ?? [];
  const oldSingleOutline = state.outlineInCamera && state.outlineInCamera.length >= 3 ? [state.outlineInCamera] : [];
  leftOutOutlinesInCamera = state.leftOutOutlinesInCamera ?? oldSingleOutline;
  activeCameraId = state.cameraId;
  // Sessions saved before finder magnets had ids get ids from their order, which is stable.
  magnetsFoundByFinder = (state.magnetsFoundByFinder ?? []).map((found, index) => ({ ...found, id: found.id ?? `found-0-${index}` }));
  finderMagnetIdsRemovedByHand = new Set(state.finderMagnetIdsRemovedByHand ?? []);
  const savedMagnets = state.magnets.map((saved) => ({ ...saved }));
  if (savedMagnets.some((saved) => saved.id.startsWith("magnet-"))) giveFirstVersionMagnetsStableIds(savedMagnets);

  // The voice may only start after a click, so a session saved while guiding reopens one click earlier, on the layout screen.
  let screen: ScreenName = state.screen === "guide" ? "layout" : state.screen;
  if (pictures) {
    // The scan and the magnets are loaded even when the corners are being re-clicked, so nothing is lost
    // if the page reloads half-way through that.
    const asImageData = (saved: SavedPicture) => new ImageData(new Uint8ClampedArray(saved.data), saved.width, saved.height);
    scannedDoorPicture = asImageData(pictures.scannedDoorPicture);
    sharpDoorPicture = asImageData(pictures.sharpDoorPicture);
    magnets = savedMagnets.map((saved) => ({ ...saved, cutout: cutOutMagnetPicture(saved.box) }));
    for (const magnet of magnets) knownMagnetsById.set(magnet.id, magnet);
  }
  if (cornersInCamera.length === 4 && pictures) {
    doorView = doorViewFromCorners(cornersInCamera, DOOR_LONGEST_SIDE_IN_PIXELS, { width: pictures.scannedDoorPicture.width, height: pictures.scannedDoorPicture.height });
    workOutAreasInsideLeftOutOutlines();
  } else {
    screen = "setup";
  }
  showScreen(screen);
  element("restored-note").hidden = screen === "setup";
  await startCamera(state.cameraId);
}

element("command-list").replaceChildren(
  ...SPOKEN_COMMANDS.map((entry) => {
    const row = document.createElement("li");
    const phrase = document.createElement("b");
    phrase.textContent = `"${entry.phrase}"`;
    row.append(phrase, ` ${entry.meaning}`);
    return row;
  }),
);

window.addEventListener("resize", () => {
  if (currentScreen === "scan" && scannedDoorPicture) fitPictureOnScreen(element<HTMLCanvasElement>("scan-view"));
});

void startFromSavedSession();
