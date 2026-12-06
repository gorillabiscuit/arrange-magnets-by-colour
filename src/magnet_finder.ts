import { Point, Rect } from "./geometry";

export interface FoundMagnet {
  box: Rect;
  outline: Point[];
}

/**
 * Asks the magnet finder helper on this Mac (magnet_finder/server.py, started by `pnpm dev`)
 * to find every magnet in a picture. Positions come back in that picture's pixels.
 */
export async function findMagnetsInPicture(picture: HTMLCanvasElement): Promise<{ magnets: FoundMagnet[]; seconds: number }> {
  const png = await new Promise<Blob>((resolve, reject) =>
    picture.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The door picture could not be turned into an image file."))), "image/png"),
  );
  let response: Response;
  try {
    response = await fetch("/magnet-finder/find-magnets", { method: "POST", body: png });
  } catch (cause) {
    throw new Error("The magnet finder could not be reached. Start the app with `pnpm --dir ~/Code/magnet-gradient dev`, which starts it too.", { cause });
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    const reason = body?.error ?? `status ${response.status}`;
    throw new Error(
      response.status === 502 || response.status === 504
        ? "The magnet finder is not running, or it stopped while working. Start the app with `pnpm --dir ~/Code/magnet-gradient dev`, which starts it too, and look in that terminal for its message."
        : `The magnet finder failed: ${reason}`,
    );
  }
  return {
    seconds: body.seconds,
    magnets: (body.magnets as { box: number[]; outline: number[][] }[]).map(({ box, outline }) => ({
      box: { x: box[0], y: box[1], width: box[2], height: box[3] },
      outline: outline.map(([x, y]) => ({ x, y })),
    })),
  };
}
