import { join } from "@std/path/join";

const GOV_DATA_DIR = "./assets/files/gov-data";
const TMP_DIR = "./tmp";
const MANIFEST_PATH = join(GOV_DATA_DIR, "ons-manifest.json");
const RELEASE_TAG = "latest";
const POSTCODES_ARCHIVE_NAME = "lad-postcodes.tar.gz";

type ProductTag = "PRD_NSPL" | "NAC_LAD";

interface HubDataset {
  id: string;
  attributes: {
    name: string;
    type?: string;
    created: number;
  };
}

export interface ManifestEntry {
  id: string;
  tag: ProductTag;
  filename: string;
  createdAt: string;
  syncedAt: string;
}

export type Manifest = Partial<Record<ProductTag, ManifestEntry>>;

/**
Queries the ONS Open Geography Portal ArcGIS Hub API for the newest matching dataset.

@param tag The ONS product tag ("PRD_NSPL" or "NAC_LAD").
@param isMatch A predicate function to filter dataset titles.
@returns The most recently created matching dataset metadata.
*/
async function findLatestDataset(
  tag: ProductTag,
  isMatch: (dataset: HubDataset) => boolean,
): Promise<HubDataset> {
  const url =
    `https://geoportal.statistics.gov.uk/api/v3/datasets?filter[tags]=${tag}&sort=-created&page[size]=25`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `ONS API request failed (${response.status}): ${await response.text()}`,
    );
  }

  const json = await response.json();
  const datasets: HubDataset[] = json.data ?? [];

  const match = datasets.find((dataset) => isMatch(dataset));
  if (!match) {
    throw new Error(`No matching dataset found for tag "${tag}".`);
  }

  return match;
}

/**
Streams a dataset CSV from ArcGIS Open Data directly to disk.

@param datasetId The ArcGIS Hub dataset ID for a specific ONS release.
@param destinationPath The destination file path on disk.
*/
async function downloadCsvStream(
  datasetId: string,
  destinationPath: string,
): Promise<void> {
  const downloadUrl =
    `https://opendata.arcgis.com/api/v3/datasets/${datasetId}/downloads/data?format=csv&spatialRefId=4326`;

  console.log(`Downloading ${downloadUrl} -> ${destinationPath}`);
  const response = await fetch(downloadUrl);

  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to download CSV (${response.status} ${response.statusText})`,
    );
  }

  const file = await Deno.open(destinationPath, {
    create: true,
    write: true,
    truncate: true,
  });
  await response.body.pipeTo(file.writable);
}

/**
Downloads a ZIP archive from ArcGIS Open Data and extracts its CSV contents.

@param datasetId The ArcGIS Hub dataset ID for a specific ONS release.
@param destinationCsvPath The destination file path for the extracted CSV.
*/
async function downloadAndExtractZipCsv(
  datasetId: string,
  destinationCsvPath: string,
): Promise<void> {
  const itemId = datasetId.split("_", 1)[0];
  const zipUrl =
    `https://www.arcgis.com/sharing/rest/content/items/${itemId}/data`;
  const zipPath = join(TMP_DIR, `${itemId}.zip`);
  const extractDirectory = join(TMP_DIR, `extract_${itemId}`);

  console.log(`Downloading static ZIP ${zipUrl} -> ${zipPath}`);
  const response = await fetch(zipUrl);

  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to download ZIP (${response.status} ${response.statusText})`,
    );
  }

  const file = await Deno.open(zipPath, {
    create: true,
    write: true,
    truncate: true,
  });
  await response.body.pipeTo(file.writable);

  await Deno.mkdir(extractDirectory, { recursive: true });
  const unzipCommand = new Deno.Command("unzip", {
    args: [
      "-o",
      "-j",
      "-C",
      zipPath,
      "Data/NSPL_*.csv",
      "-d",
      extractDirectory,
    ],
  });
  const { success, stderr } = await unzipCommand.output();
  if (!success) {
    throw new Error(
      `Failed to unzip ${zipPath}: ${new TextDecoder().decode(stderr)}`,
    );
  }

  let extractedCsv: string | undefined;
  for await (const entry of Deno.readDir(extractDirectory)) {
    if (entry.isFile && entry.name.endsWith(".csv")) {
      extractedCsv = join(extractDirectory, entry.name);
      break;
    }
  }

  if (!extractedCsv) {
    throw new Error(`No NSPL CSV found inside ${zipPath}`);
  }

  await Deno.rename(extractedCsv, destinationCsvPath);
  await Deno.remove(zipPath);
  await Deno.remove(extractDirectory, { recursive: true });
  console.log(`Extracted CSV -> ${destinationCsvPath}`);
}

/**
Loads the local manifest tracking previously downloaded ONS dataset IDs.

@returns The parsed manifest object or an empty object if none exists.
*/
async function loadManifest(): Promise<Manifest> {
  try {
    const raw = await Deno.readTextFile(MANIFEST_PATH);
    return JSON.parse(raw) as Manifest;
  } catch {
    return {};
  }
}

/**
Checks whether a file exists on disk.

@param filePath The path to check.
@returns True if the file exists; false otherwise.
*/
async function isFilePresent(filePath: string): Promise<boolean> {
  try {
    const stat = await Deno.stat(filePath);
    return stat.isFile;
  } catch {
    return false;
  }
}

/**
Verifies that the GitHub Release exists and contains both the NSPL CSV and postcode archive.

@param expectedCsvFilename The expected PRD_NSPL CSV filename from the manifest.
@returns True if the release and both required assets exist; false otherwise.
*/
async function isReleaseHealthy(
  expectedCsvFilename?: string,
): Promise<boolean> {
  if (!expectedCsvFilename) return false;

  const repository = Deno.env.get("GITHUB_REPOSITORY");
  if (!repository) {
    // When running locally outside GitHub Actions, skip the remote release check
    return true;
  }

  const url =
    `https://api.github.com/repos/${repository}/releases/tags/${RELEASE_TAG}`;

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
  };
  const token = Deno.env.get("GH_TOKEN");
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(url, { headers });
  if (!response.ok) {
    console.log(
      `Release "${RELEASE_TAG}" not found or inaccessible (${response.status}); rebuild required.`,
    );
    return false;
  }

  const release = (await response.json()) as {
    assets?: Array<{ name: string }>;
  };
  const assetNames = new Set((release.assets ?? []).map((asset) => asset.name));

  const hasCsv = assetNames.has(expectedCsvFilename);
  const hasArchive = assetNames.has(POSTCODES_ARCHIVE_NAME);

  if (!hasCsv || !hasArchive) {
    console.log(
      `Release "${RELEASE_TAG}" is missing required assets (CSV: ${hasCsv}, Archive: ${hasArchive}); rebuild required.`,
    );
    return false;
  }

  return true;
}

/**
Deletes a previously stored CSV file if it exists on disk.

@param directory The directory containing the file.
@param filename The filename to remove.
*/
async function removeOldFile(
  directory: string,
  filename?: string,
): Promise<void> {
  if (!filename) return;
  try {
    await Deno.remove(join(directory, filename));
    console.log(`Removed old file: ${join(directory, filename)}`);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) {
      throw error;
    }
  }
}

/**
Checks a single ONS product tag against the manifest, replacing the old file if a newer release exists or state is missing.

@param manifest The current manifest object to read and update.
@param tag The ONS product tag ("PRD_NSPL" or "NAC_LAD").
@param destinationDirectory The directory where the downloaded CSV will be saved.
@param isMatch A predicate function to filter dataset titles.
@param isExistingValid Whether the existing manifest entry's file/release is still intact.
@param downloadFunction A function to download the dataset (either CSV stream or ZIP extraction).
@returns True if a dataset was downloaded; false if already up to date.
*/
async function didSyncProduct(
  manifest: Manifest,
  tag: ProductTag,
  destinationDirectory: string,
  isMatch: (dataset: HubDataset) => boolean,
  isExistingValid: boolean,
  downloadFunction: (
    datasetId: string,
    destinationPath: string,
  ) => Promise<void>,
): Promise<boolean> {
  const latest = await findLatestDataset(tag, isMatch);
  const existing = manifest[tag];

  if (isExistingValid && existing?.id === latest.id) {
    console.log(`${tag} is up to date (${existing.filename}).`);
    return false;
  }

  console.log(`Syncing ${tag}: ${latest.attributes.name}`);
  await removeOldFile(destinationDirectory, existing?.filename);

  const safeName = latest.attributes.name.replaceAll("/", "-");
  const filename = `${safeName}.csv`;
  await downloadFunction(latest.id, join(destinationDirectory, filename));

  manifest[tag] = {
    id: latest.id,
    tag,
    filename,
    createdAt: new Date(latest.attributes.created).toISOString(),
    syncedAt: new Date().toISOString(),
  };

  return true;
}

/**
Checks for new ONS NSPL and LAD lookup releases, removes old CSVs, and downloads updates.

@param options Optional flags controlling sync behavior (e.g. `isForced` to bypass cache checks).
@param options.isForced If true, forces a re-download of datasets regardless of manifest state.
@returns An object indicating which datasets were updated and the updated manifest.
*/
export async function syncOnsDatasets(
  options: { isForced?: boolean } = {},
): Promise<{
  isNsplUpdated: boolean;
  isLadUpdated: boolean;
  manifest: Manifest;
}> {
  const { isForced = false } = options;

  await Deno.mkdir(GOV_DATA_DIR, { recursive: true });
  await Deno.mkdir(TMP_DIR, { recursive: true });
  const manifest = await loadManifest();

  const isNsplReleaseValid = !isForced &&
    (await isReleaseHealthy(manifest.PRD_NSPL?.filename));
  const isNsplUpdated = await didSyncProduct(
    manifest,
    "PRD_NSPL",
    TMP_DIR,
    (dataset) =>
      /National Statistics Postcode Lookup/i.test(dataset.attributes.name) &&
      !/Hosted Table/i.test(dataset.attributes.name) &&
      dataset.attributes.type === "CSV Collection",
    isNsplReleaseValid,
    downloadAndExtractZipCsv,
  );

  const isLadFileValid = !isForced &&
    Boolean(manifest.NAC_LAD?.filename) &&
    (await isFilePresent(join(GOV_DATA_DIR, manifest.NAC_LAD!.filename)));

  const isLadUpdated = await didSyncProduct(
    manifest,
    "NAC_LAD",
    GOV_DATA_DIR,
    (dataset) =>
      /Local Authority Districts/i.test(dataset.attributes.name) &&
      /Names and Codes in the UK/i.test(dataset.attributes.name),
    isLadFileValid,
    downloadCsvStream,
  );

  if (isNsplUpdated || isLadUpdated) {
    await Deno.writeTextFile(
      MANIFEST_PATH,
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
  }

  return { isNsplUpdated, isLadUpdated, manifest };
}

if (import.meta.main) {
  const isForced = Deno.args.includes("--force");
  if (isForced) {
    console.log("Force flag detected: bypassing manifest and release checks.");
  }

  const { generateLadPostcodesInWorker } = await import(
    "../src/generate-site/files-lad-postcodes/files-lad-postcodes.mts"
  );

  const { isNsplUpdated, manifest } = await syncOnsDatasets({ isForced });

  if (isNsplUpdated && manifest.PRD_NSPL) {
    const nsplPath = join(TMP_DIR, manifest.PRD_NSPL.filename);
    const outputDirectory = join(TMP_DIR, "lad-postcodes");

    await Deno.mkdir(outputDirectory, { recursive: true });
    await generateLadPostcodesInWorker(nsplPath, outputDirectory);

    const githubOutput = Deno.env.get("GITHUB_OUTPUT");
    if (githubOutput) {
      await Deno.writeTextFile(githubOutput, `nspl_path=${nsplPath}\n`, {
        append: true,
      });
    }
  }
}
