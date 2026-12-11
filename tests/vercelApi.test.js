import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, it } from "node:test";

const previousVercelValue = process.env.VERCEL;
process.env.VERCEL = "1";
const { default: handler } = await import("../api/handler.js");
if (previousVercelValue === undefined) {
  delete process.env.VERCEL;
} else {
  process.env.VERCEL = previousVercelValue;
}

const server = createServer(handler);

before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

describe("Vercel API adapter", () => {
  it("forwards the rewritten health-check path to Express", async () => {
    const response = await fetch(`${getServerUrl()}/api/handler?__careloop_path=health`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
  });

  it("forwards the rewritten Guide registration path to Express", async () => {
    const response = await fetch(
      `${getServerUrl()}/api/handler?__careloop_path=auth/create-guide`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      }
    );

    assert.notEqual(response.status, 404);
    assert.match(response.headers.get("content-type") || "", /application\/json/i);
    assert.ok([400, 503].includes(response.status));
  });
});

function getServerUrl() {
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}
