import { sleep } from "../lib/sleep/sleep.mts";

const API_BASE_URL = "https://api.ratings.food.gov.uk/";

const fetchInit = {
  headers: {
    accept: "application/json",
    "accept-language": "",
    "sec-ch-ua":
      '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"macOS"',
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-site",
    "sec-gpc": "1",
    "x-api-version": "2",
  },
  referrer: "https://ratings.food.gov.uk/",
  referrerPolicy: "strict-origin-when-cross-origin",
  body: null,
  method: "GET",
  mode: "cors",
  credentials: "omit",
} satisfies RequestInit;

type FetchInitOptions = {
  language?: "cy-GB" | "en-GB";
  type?: "json" | "xml";
};

const createFetchInit = (options?: FetchInitOptions): RequestInit => {
  const language = options?.language === "cy-GB" ? "cy-GB" : "";
  const type = `application/${options?.type ?? "json"}`;

  return {
    ...fetchInit,
    headers: {
      ...fetchInit.headers,
      accept: type,
      "accept-language": language,
    },
  };
};

const fetchEndpoint = async (
  path: string,
  options?: FetchInitOptions,
): Promise<string> => {
  const url = `${API_BASE_URL}/${path}`;
  const response = await fetch(url, createFetchInit(options));

  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${url}: ${response.status} ${response.statusText}`,
    );
  }

  return await response.text();
};

export const authorities = (options?: FetchInitOptions): Promise<string> =>
  fetchEndpoint("authorities", options);

export const businessTypes = (options?: FetchInitOptions): Promise<string> =>
  fetchEndpoint("businesstypes", options);

export const countries = (options?: FetchInitOptions): Promise<string> =>
  fetchEndpoint("countries", options);

export const ratings = (options?: FetchInitOptions): Promise<string> =>
  fetchEndpoint("ratings", options);

export const regions = (options?: FetchInitOptions): Promise<string> =>
  fetchEndpoint("regions", options);

export const schemeTypes = (options?: FetchInitOptions): Promise<string> =>
  fetchEndpoint("schemetypes", options);

export const scoreDescriptors = (options?: FetchInitOptions): Promise<string> =>
  fetchEndpoint("scoredescriptors", options);

export const localAuthorityData = async (url: string): Promise<string> => {
  // It appears the redirect handler is rate limited, but the data files are not.
  // This skips the redirect handler and fetches the data directly.
  // This may break if the redirect handler is repointed elsewhere.
  const redirectedURL = url.replace(
    /^https:\/\/ratings\.food\.gov\.uk\/OpenDataFiles\//,
    "https://ratings.food.gov.uk/api/open-data-files/",
  );

  const maxAttempts = 5;
  let delay = 1000;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(redirectedURL, fetchInit);
      const content = await response.text();

      if (response.ok) {
        return content;
      }

      if (response.status === 504 && attempt < maxAttempts) {
        console.warn(
          `Attempt ${attempt} failed for ${redirectedURL}: 504 Gateway Timeout. Retrying in ${
            delay / 1000
          }s...`,
        );
        await sleep(delay);
        delay *= 2;
        continue;
      }

      throw new Error(
        `Failed to fetch local authority data from ${redirectedURL} after ${attempt} attempts: ${response.status} ${response.statusText} - ${content}`,
      );
    } catch (error: unknown) {
      if (attempt >= maxAttempts) {
        throw new Error(
          `Failed to fetch local authority data from ${redirectedURL} after ${attempt} attempts. Last error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      console.warn(
        `Attempt ${attempt} failed for ${redirectedURL} with error: ${
          error instanceof Error ? error.message : String(error)
        }. Retrying in ${delay / 1000}s...`,
      );
      await sleep(delay);
      delay *= 2;
    }
  }

  throw new Error(
    `Failed to fetch local authority data from ${redirectedURL} after ${maxAttempts} attempts.`,
  );
};
