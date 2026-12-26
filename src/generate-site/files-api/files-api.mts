import { join } from "@std/path";
import { ensureDir, walk } from "@std/fs";
import { prettyPrintXml } from "../../lib/xml/xml.mts";
import * as api from "../../ratings-api/rest.mts";
import { sleep } from "../../lib/sleep/sleep.mts";

const APIBuildPath = join("build", "files", "api");

/**
Formats JSON and XML files in the specified directory.
*/
const formatApiFiles = async (): Promise<void> => {
  console.log(`Starting formatting for files in ${APIBuildPath}...`);

  try {
    let isExistingDirectory = true;
    try {
      await Deno.stat(APIBuildPath);
    } catch {
      isExistingDirectory = false;
    }
    if (!isExistingDirectory) {
      console.warn(`Directory does not exist: ${APIBuildPath}`);
      return;
    }

    let wereAnyFound = false;
    const directoryEntries = walk(APIBuildPath, {
      exts: [".json", ".xml"],
      includeDirs: false,
      maxDepth: 1,
    });

    for await (const directoryEntry of directoryEntries) {
      if (!directoryEntry.isFile) continue;

      wereAnyFound = true;
      console.log(`Processing: ${directoryEntry.name} in ${APIBuildPath}`);

      const filePath = directoryEntry.path;

      if (directoryEntry.name.endsWith(".json")) {
        try {
          const content = await Deno.readTextFile(filePath);
          const jsonObject = JSON.parse(content);
          const formattedContent = `${JSON.stringify(jsonObject, null, 2)}\n`;
          await Deno.writeTextFile(filePath, formattedContent);
          console.log(`Formatted JSON file: ${filePath}`);
        } catch (error) {
          console.error(
            `Error formatting JSON file ${filePath}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      } else if (directoryEntry.name.endsWith(".xml")) {
        try {
          const content = await Deno.readTextFile(filePath);
          const formattedContent = prettyPrintXml(content);
          await Deno.writeTextFile(filePath, formattedContent);
          console.log(`Formatted XML file: ${filePath}`);
        } catch (error) {
          console.error(
            `Error formatting XML file ${filePath}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }

    if (!wereAnyFound) {
      console.warn(`No .json or .xml files found in ${APIBuildPath}`);
    }

    console.log(`Formatting completed for files in ${APIBuildPath}.`);
  } catch (error) {
    console.error(
      `Error reading directory ${APIBuildPath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
};

export const getFilesApi = async (): Promise<void> => {
  await ensureDir(APIBuildPath);

  const endpoints = [
    { name: "authorities", fn: api.authorities },
    { name: "business-types", fn: api.businessTypes },
    { name: "countries", fn: api.countries },
    { name: "ratings", fn: api.ratings },
    { name: "regions", fn: api.regions },
    { name: "scheme-types", fn: api.schemeTypes },
    { name: "score-descriptors", fn: api.scoreDescriptors },
  ] as const;

  for (const language of ["en-GB", "cy-GB"] as const) {
    for (const type of ["json", "xml"] as const) {
      for (const endpoint of endpoints) {
        await sleep(1000);
        const response = await endpoint.fn({ language, type });
        await Deno.writeTextFile(
          join(APIBuildPath, `${endpoint.name}-${language}.${type}`),
          response,
        );
      }
    }
  }

  await formatApiFiles();
};
