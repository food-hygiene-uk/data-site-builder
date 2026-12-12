import { join } from "@std/path/join";
import { generateLadPostcodesInWorker } from "../src/generate-site/files-lad-postcodes/files-lad-postcodes.mts";

const GOV_DATA_DIR = "./assets/files/gov-data";
const MANIFEST_PATH = join(GOV_DATA_DIR, "ons-manifest.json");
const DEFAULT_OUTPUT_DIR = "./tmp/lad-postcodes";

/**
Resolves the input NSPL CSV path from CLI arguments or `ons-manifest.json`.

@returns The path to the PRD_NSPL CSV file, or null if none is configured.
*/
async function resolveInputFile(): Promise<string | null> {
  if (Deno.args[0]) {
    return Deno.args[0];
  }

  try {
    const raw = await Deno.readTextFile(MANIFEST_PATH);
    const manifest = JSON.parse(raw) as { PRD_NSPL?: { filename?: string } };
    const filename = manifest.PRD_NSPL?.filename;
    return filename ? join(GOV_DATA_DIR, filename) : null;
  } catch {
    return null;
  }
}

if (import.meta.main) {
  const inputFile = await resolveInputFile();

  if (!inputFile) {
    throw new Error(
      "No PRD_NSPL input file provided or found in ons-manifest.json.",
    );
  }

  const outputDirectory = Deno.args[1] ?? DEFAULT_OUTPUT_DIR;

  await Deno.mkdir(outputDirectory, { recursive: true });
  await generateLadPostcodesInWorker(inputFile, outputDirectory);
  console.log("LAD postcode generation completed successfully.");
}
