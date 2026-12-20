import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

const sourcePath = fileURLToPath(
  new URL("../.github/workflows/main.yml", import.meta.url)
);
const source = await readFile(sourcePath, "utf8");
const { GET } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

async function invokeHandler({ accessKey, fetchImpl, query } = {}) {
  const previousKey = process.env.UNSPLASH_ACCESS_KEY;
  const previousFetch = globalThis.fetch;

  if (accessKey === undefined) {
    delete process.env.UNSPLASH_ACCESS_KEY;
  } else {
    process.env.UNSPLASH_ACCESS_KEY = accessKey;
  }
  globalThis.fetch = fetchImpl ?? previousFetch;

  try {
    const url = new URL("https://example.test/api/images");
    if (query !== undefined) url.searchParams.set("query", query);
    return await GET({ url: url.toString() });
  } finally {
    if (previousKey === undefined) {
      delete process.env.UNSPLASH_ACCESS_KEY;
    } else {
      process.env.UNSPLASH_ACCESS_KEY = previousKey;
    }
    globalThis.fetch = previousFetch;
  }
}

test("returns a configuration error without calling the provider when the key is missing", async () => {
  let fetchCalled = false;
  const response = await invokeHandler({
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error("fetch should not be called");
    },
  });

  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: "Image search is not configured",
  });
  assert.equal(fetchCalled, false);
});

test("rejects empty and whitespace-only queries without calling the provider", async (t) => {
  for (const query of ["", "   "]) {
    await t.test(JSON.stringify(query), async () => {
      let fetchCalled = false;
      const response = await invokeHandler({
        accessKey: "test-key",
        query,
        fetchImpl: async () => {
          fetchCalled = true;
          throw new Error("fetch should not be called");
        },
      });

      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), {
        error: "Query must not be empty",
      });
      assert.equal(fetchCalled, false);
    });
  }
});

test("maps provider server failures to a gateway error", async () => {
  const response = await invokeHandler({
    accessKey: "test-key",
    fetchImpl: async () =>
      Response.json({ errors: ["unavailable"] }, { status: 503 }),
  });

  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "Unable to search images" });
});

test("returns a gateway timeout when the provider request times out", async () => {
  const originalTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => originalTimeout.call(AbortSignal, 1);

  let response;
  try {
    response = await invokeHandler({
      accessKey: "test-key",
      fetchImpl: async (_url, { signal }) => {
        assert.ok(signal instanceof AbortSignal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      },
    });
  } finally {
    AbortSignal.timeout = originalTimeout;
  }

  assert.equal(response.status, 504);
  assert.deepEqual(await response.json(), { error: "Image search timed out" });
});

test("returns provider data and sends the expected request for a successful search", async () => {
  const payload = { results: [{ id: "photo-1" }] };
  let requestedUrl;
  let requestOptions;

  const response = await invokeHandler({
    accessKey: "test-key",
    query: "neon & rain",
    fetchImpl: async (url, options) => {
      requestedUrl = new URL(url);
      requestOptions = options;
      return Response.json(payload);
    },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), payload);
  assert.equal(requestedUrl.searchParams.get("query"), "neon & rain");
  assert.equal(requestedUrl.searchParams.get("per_page"), "9");
  assert.equal(requestOptions.headers.Authorization, "Client-ID test-key");
  assert.equal(
    response.headers.get("cache-control"),
    "public, s-maxage=300, stale-while-revalidate=900"
  );
});
