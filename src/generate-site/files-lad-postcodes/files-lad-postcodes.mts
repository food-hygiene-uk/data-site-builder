import type { WorkerRequest, WorkerResponse } from "./worker.mts";

/**
Offloads LAD postcode prefix generation to a background Web Worker.

@param inputFile - Optional path to the ONS postcode CSV file.
@param outputDirectory - Optional directory where JSON outputs will be written.
@returns A promise that resolves once the worker finishes writing all files.
*/
export function generateLadPostcodesInWorker(
  inputFile?: string,
  outputDirectory?: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("worker.mts", import.meta.url).href, {
      type: "module",
    });

    worker.addEventListener(
      "message",
      (event: MessageEvent<WorkerResponse>) => {
        worker.terminate();
        if (event.data.ok) {
          resolve();
        } else {
          reject(new Error(event.data.error));
        }
      },
    );

    worker.addEventListener("error", (event: ErrorEvent) => {
      event.preventDefault();
      worker.terminate();
      reject(new Error(event.message || "Worker encountered an unknown error"));
    });

    const payload: WorkerRequest = { inputFile, outputDir: outputDirectory };
    worker.postMessage(payload);
  });
}
