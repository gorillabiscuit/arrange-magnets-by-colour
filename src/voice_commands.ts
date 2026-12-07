import { createModel } from "vosk-browser";

export type VoiceCommand = "done" | "skip" | "repeat" | "which_one" | "where" | "undo" | "pause" | "continue" | "how_many_left" | "check";

/**
 * Everything the app understands. The app's own spoken sentences never contain one of these
 * phrases in full, so it cannot give itself a command when its voice reaches the microphone.
 */
export const SPOKEN_COMMANDS: { phrase: string; command: VoiceCommand; meaning: string }[] = [
  { phrase: "done", command: "done", meaning: "it is on its spot, next one" },
  { phrase: "skip", command: "skip", meaning: "suggest a different magnet" },
  { phrase: "repeat", command: "repeat", meaning: "say that again" },
  { phrase: "which one", command: "which_one", meaning: "describe the magnet" },
  { phrase: "where", command: "where", meaning: "describe where it goes" },
  { phrase: "undo", command: "undo", meaning: "go back to the previous magnet" },
  { phrase: "pause", command: "pause", meaning: "stop until you say continue" },
  { phrase: "continue", command: "continue", meaning: "carry on after a pause" },
  { phrase: "how many left", command: "how_many_left", meaning: "how many magnets still to place" },
  { phrase: "check", command: "check", meaning: "look at the whole door and say what is left to fix" },
];

/**
 * The command in what was heard, or null. The recogniser writes "[unk]" for each stretch of
 * sound it does not know. One such stretch next to a command is tolerated (a cough, a click);
 * more than that means it was ordinary talk that happened to contain a command word.
 */
export function commandFromHeardText(heardText: string): VoiceCommand | null {
  const words = heardText.trim().toLowerCase().split(/\s+/);
  const unknownStretches = words.filter((word) => word === "[unk]").length;
  if (unknownStretches > 1) return null;
  const spoken = words.filter((word) => word !== "[unk]").join(" ");
  return SPOKEN_COMMANDS.find((entry) => entry.phrase === spoken)?.command ?? null;
}

export interface CommandRecogniser {
  /** Feed it sound; it calls back when a command was spoken. */
  hear(samples: Float32Array): void;
  close(): void;
}

/**
 * A speech recogniser that runs inside this page (no audio leaves the Mac) and only knows the
 * command phrases, which makes it quick and hard to confuse.
 *
 * @param onHeardText called with whatever it made of each finished utterance, command or not.
 */
export async function startCommandRecogniser(
  soundSampleRate: number,
  onCommand: (command: VoiceCommand) => void,
  onHeardText: (text: string) => void,
): Promise<CommandRecogniser> {
  const model = await createModel("/vosk/vosk-model-small-en-us-0.15.tar.gz");
  const phrasesItMayHear = [...SPOKEN_COMMANDS.map((entry) => entry.phrase), "[unk]"];
  const recogniser = new model.KaldiRecognizer(soundSampleRate, JSON.stringify(phrasesItMayHear));

  // Only a finished utterance counts. Acting on the words mid-sentence was tried and reacted to
  // ordinary talk: "could you pass me the salt" was briefly heard as "continue".
  recogniser.on("result", (message) => {
    if (message.event !== "result" || !message.result.text) return;
    onHeardText(message.result.text);
    const command = commandFromHeardText(message.result.text);
    if (command) onCommand(command);
  });

  return {
    hear: (samples) => recogniser.acceptWaveformFloat(samples, soundSampleRate),
    close: () => {
      recogniser.remove();
      model.terminate();
    },
  };
}

export interface MicrophoneListener {
  microphoneName: string;
  stop(): void;
}

/** Opens the Mac's current input (the AirPods when they are connected) and listens for commands until stopped. */
export async function listenForCommandsOnMicrophone(
  onCommand: (command: VoiceCommand) => void,
  onHeardText: (text: string) => void,
): Promise<MicrophoneListener> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (cause) {
    throw new Error(`The microphone could not be opened (${(cause as Error).message}). Allow microphone access for this page.`, { cause });
  }
  const audio = new AudioContext();
  const recogniser = await startCommandRecogniser(audio.sampleRate, onCommand, onHeardText);
  const microphone = audio.createMediaStreamSource(stream);
  // ScriptProcessorNode is the older way to read raw sound, but it is the one the recogniser's own examples use and it needs no extra file.
  const tap = audio.createScriptProcessor(4096, 1, 1);
  tap.onaudioprocess = (event) => recogniser.hear(new Float32Array(event.inputBuffer.getChannelData(0)));
  microphone.connect(tap);
  tap.connect(audio.destination);
  return {
    microphoneName: stream.getAudioTracks()[0].label || "the default microphone",
    stop: () => {
      tap.disconnect();
      microphone.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      recogniser.close();
      void audio.close();
    },
  };
}
