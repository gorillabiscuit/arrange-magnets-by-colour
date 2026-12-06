/**
 * Asks a model running in LM Studio on this Mac to name a magnet from its picture.
 * Requests go to /lmstudio, which the dev server forwards to LM Studio at localhost:1234,
 * so no picture leaves this computer.
 */

const NAMING_INSTRUCTION =
  "This is a photo of one fridge magnet. Give it a short name of two to four words that its owner " +
  "would recognise it by, such as the place, animal or thing it shows. If it has a place name written " +
  "on it, use that. Reply with the name only, no punctuation.";

export async function listLocalModels(): Promise<string[]> {
  let response: Response;
  try {
    response = await fetch("/lmstudio/v1/models");
  } catch (cause) {
    throw new Error("LM Studio's local server is not reachable. Open LM Studio and start its server.", { cause });
  }
  if (!response.ok) throw new Error(`LM Studio's local server is not reachable (status ${response.status}). Open LM Studio and start its server.`);
  const body = (await response.json()) as { data: { id: string }[] };
  return body.data.map((model) => model.id).filter((id) => !id.includes("embed"));
}

export async function nameMagnetFromPicture(modelId: string, pictureAsDataUrl: string): Promise<string> {
  const response = await fetch("/lmstudio/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: modelId,
      temperature: 0,
      max_tokens: 200,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: NAMING_INSTRUCTION },
            { type: "image_url", image_url: { url: pictureAsDataUrl } },
          ],
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`The model "${modelId}" could not name the picture (status ${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as { choices: { message: { content: string } }[] };
  const name = body.choices[0].message.content.trim().split("\n")[0].replace(/^["'*\s]+|["'*.\s]+$/g, "");
  if (!name) throw new Error(`The model "${modelId}" returned an empty name.`);
  return name;
}
