/// <reference no-default-lib="true" />
/// <reference lib="deno.worker" />

import { generateLadPostcodes } from "./sync.mts";

export interface WorkerRequest {
  inputFile?: string;
  outputDir?: string;
}

export type WorkerResponse = { ok: true } | { ok: false; error: string };

/**
Handles incoming build requests on the worker thread.

@param event - The message event containing the request payload.
@returns A promise that resolves once the LAD postcode generation is complete.
*/
globalThis.addEventListener(
  "message",
  async (event: MessageEvent<WorkerRequest>): Promise<void> => {
    const { inputFile, outputDir } = event.data ?? {};

    try {
      await generateLadPostcodes(inputFile, outputDir);
      const response: WorkerResponse = { ok: true };
      globalThis.postMessage(response);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const response: WorkerResponse = { ok: false, error: message };
      globalThis.postMessage(response);
    }
  },
);
