import { join } from "@std/path/join";

// Configuration
const DEFAULT_INPUT_FILE =
  "./dist/files/gov-data/National_Statistics_Postcode_Lookup_(February_2026)_for_the_UK_(Hosted_Table).csv";
const DEFAULT_OUTPUT_DIR = "./dist/files/lad-postcodes";

interface TrieNode {
  lads: Set<string>;
  children: Map<string, TrieNode>;
}

interface ParseState {
  pcdsIndex: number;
  ladIndex: number;
  dotermIndex: number;
  totalRows: number;
  activeRows: number;
}

/**
Creates a new TrieNode with an empty set of LADs and an empty map of children.

@returns A new TrieNode object.
*/
function createNode(): TrieNode {
  return { lads: new Set(), children: new Map() };
}

/**
Parses a CSV line into an array of strings, handling quoted values.

@param line The CSV line to parse.
@returns An array of strings representing the parsed columns.
*/
function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let isInQuotes = false;

  for (const char of line) {
    if (char === '"') {
      isInQuotes = !isInQuotes;
    } else if (char === "," && !isInQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

/**
Inserts a normalized postcode and its corresponding LAD code into the Trie.

@param root The root node of the Trie.
@param postcode The normalized uppercase postcode without spaces.
@param lad The Local Authority District (LAD) code.
*/
function insertPostcode(root: TrieNode, postcode: string, lad: string): void {
  let current = root;
  for (const char of postcode) {
    let next = current.children.get(char);
    if (!next) {
      next = createNode();
      current.children.set(char, next);
    }
    next.lads.add(lad);
    current = next;
  }
}

/**
Processes a single CSV line, updating the parse state and Trie structure.

@param line The CSV line to process.
@param root The root node of the Trie.
@param state The mutable parsing state tracking column indices and row counts.
*/
function processLine(line: string, root: TrieNode, state: ParseState): void {
  const cols = parseCsvLine(line);

  if (state.pcdsIndex === -1) {
    cols[0] = cols[0].replace(/^\u{FEFF}/u, "");
    state.pcdsIndex = cols.indexOf("pcds");
    state.ladIndex = cols.findIndex((col) => /^lad\d{2}cd$/i.test(col));
    state.dotermIndex = cols.indexOf("doterm");

    if (state.pcdsIndex === -1 || state.ladIndex === -1) {
      throw new Error(
        `Missing required headers. Found: ${cols.slice(0, 15).join(", ")}`,
      );
    }

    console.log(`Using LAD column: ${cols[state.ladIndex]}`);
    return;
  }

  state.totalRows++;

  // 1. Exclude historical/terminated postcodes
  if (state.dotermIndex !== -1) {
    const doterm = (cols[state.dotermIndex] ?? "").trim();
    if (doterm !== "" && doterm !== "0") {
      return;
    }
  }

  // 2. Normalize postcode and LAD
  const postcode = (cols[state.pcdsIndex] ?? "")
    .replaceAll(/\s+/g, "")
    .toUpperCase();
  const lad = (cols[state.ladIndex] ?? "").trim();

  // Skip empty values or pseudo LAD codes (e.g. L99999999, M99999999, S99999999)
  if (!postcode || !lad || /^[A-Z]9{8}$/.test(lad)) {
    return;
  }

  // 3. Insert into Trie
  insertPostcode(root, postcode, lad);

  state.activeRows++;
  if (state.activeRows % 500_000 === 0) {
    console.log(
      `Processed ${state.activeRows.toLocaleString()} active postcodes...`,
    );
  }
}

/**
Streams a CSV file in 64KB chunks and populates the postcode Trie.

@param inputFile Path to the input ONS postcode CSV file.
@param root The root node of the Trie.
@param state The mutable parsing state tracking column indices and row counts.
*/
async function processCSV(
  inputFile: string,
  root: TrieNode,
  state: ParseState,
): Promise<void> {
  let leftover = "";
  const file = await Deno.open(inputFile, { read: true });

  try {
    const decoder = new TextDecoder();
    const buffer = new Uint8Array(64 * 1024);

    console.log("Streaming CSV in 64KB chunks...");

    while (true) {
      const bytesRead = await file.read(buffer);
      if (bytesRead === null) break;

      leftover += decoder.decode(buffer.subarray(0, bytesRead), {
        stream: true,
      });

      const lines = leftover.split(/\r\n|\n|\r/);
      leftover = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.trim()) continue;
        processLine(line, root, state);
      }
    }

    if (leftover.trim()) {
      processLine(leftover, root, state);
    }
  } finally {
    file.close();
  }
}

/**
Adds a prefix to the results map for a given LAD.

@param results The map storing prefixes grouped by LAD code.
@param lad The LAD code.
@param prefix The unique prefix to add.
*/
function addResult(
  results: Map<string, string[]>,
  lad: string,
  prefix: string,
): void {
  let list = results.get(lad);
  if (!list) {
    list = [];
    results.set(lad, list);
  }
  list.push(prefix);
}

/**
Collects the shortest unique prefixes for each LAD from the Trie structure.

@param node The current Trie node.
@param prefix The prefix built so far.
@param results The map collecting unique prefixes per LAD.
*/
function collectPrefixes(
  node: TrieNode,
  prefix: string,
  results: Map<string, string[]>,
): void {
  // Always traverse downward from the root node (prefix === "")
  if (prefix.length === 0) {
    for (const [char, child] of node.children) {
      collectPrefixes(child, prefix + char, results);
    }
    return;
  }

  // Found a branch belonging exclusively to a single LAD
  if (node.lads.size === 1) {
    const [onlyLad] = node.lads;
    addResult(results, onlyLad, prefix);
    return;
  }

  if (node.lads.size <= 1) {
    return;
  }

  // Handle leaf collisions where multiple LADs share an identical full postcode
  if (node.children.size === 0) {
    for (const lad of node.lads) {
      addResult(results, lad, prefix);
    }
    return;
  }

  // Multiple LADs share this prefix; keep going deeper
  for (const [char, child] of node.children) {
    collectPrefixes(child, prefix + char, results);
  }
}

/**
Splits the collected LAD prefixes into 2-character bucket maps for client-side chunking.

@param results The complete map of LAD codes to sorted postcode prefixes.
@returns A nested map keyed by 2-character lowercase bucket -> LAD code -> prefixes.
*/
function buildPrefixChunks(
  results: Map<string, string[]>,
): Map<string, Map<string, string[]>> {
  const chunks = new Map<string, Map<string, string[]>>();

  for (const [lad, prefixes] of results) {
    for (const prefix of prefixes) {
      const bucketKey = prefix.slice(0, 2).toLowerCase();

      let ladMap = chunks.get(bucketKey);
      if (!ladMap) {
        ladMap = new Map<string, string[]>();
        chunks.set(bucketKey, ladMap);
      }

      let bucketPrefixes = ladMap.get(lad);
      if (!bucketPrefixes) {
        bucketPrefixes = [];
        ladMap.set(lad, bucketPrefixes);
      }

      bucketPrefixes.push(prefix);
    }
  }

  return chunks;
}

/**
Generates the full LAD postcode lookup JSON and 2-character split chunk files.

@param inputFile Path to the ONS postcode CSV file.
@param outputDirectory Directory where `all.json` and split chunk files will be written.
*/
export async function generateLadPostcodes(
  inputFile = DEFAULT_INPUT_FILE,
  outputDirectory = DEFAULT_OUTPUT_DIR,
): Promise<void> {
  const root = createNode();
  const state: ParseState = {
    pcdsIndex: -1,
    ladIndex: -1,
    dotermIndex: -1,
    totalRows: 0,
    activeRows: 0,
  };

  await processCSV(inputFile, root, state);

  const results = new Map<string, string[]>();
  collectPrefixes(root, "", results);

  for (const prefixes of results.values()) {
    // eslint-disable-next-line unicorn/require-array-sort-compare
    prefixes.sort();
  }

  await Deno.mkdir(outputDirectory, { recursive: true });

  const allJsonPath = join(outputDirectory, "all.json");
  await Deno.writeTextFile(
    allJsonPath,
    JSON.stringify(Object.fromEntries(results)),
  );

  console.log(
    `Done. Scanned ${state.totalRows.toLocaleString()} total rows; kept ${state.activeRows.toLocaleString()} active postcodes.`,
  );
  console.log(`Root branches: ${root.children.size}`);
  console.log(`Saved prefixes for ${results.size} LADs to ${allJsonPath}`);

  const chunks = buildPrefixChunks(results);
  const writeTasks = Array.from(chunks, ([bucketKey, ladMap]) => {
    const chunkPath = join(outputDirectory, `${bucketKey}.json`);
    return Deno.writeTextFile(
      chunkPath,
      JSON.stringify(Object.fromEntries(ladMap)),
    );
  });

  await Promise.all(writeTasks);
  console.log(
    `Generated ${chunks.size} split chunk files in ${outputDirectory}`,
  );
}
