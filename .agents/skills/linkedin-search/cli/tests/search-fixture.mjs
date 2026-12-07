import { SEARCH_URL } from "../src/helpers.ts";

// The command runs in a separate Bun process from the tests.
globalThis.fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin + url.pathname !== SEARCH_URL) {
    throw new Error(`Unexpected request in the LinkedIn CLI fixture: ${url.origin}${url.pathname}`);
  }
  return new Response("");
};
