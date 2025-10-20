import "./load-env.js";

import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";

import { ConduitFetchError, type ConduitFetchResponse } from "@conduit/partner-sdk";

ed.hashes.sha512 = (message: Uint8Array | Uint8Array[]) => {
  const hash = createHash("sha512");

  if (Array.isArray(message)) {
    for (const chunk of message) {
      hash.update(chunk);
    }
  } else {
    hash.update(message);
  }

  return new Uint8Array(hash.digest());
};

await import("@conduit/partner-sdk/fetch-auto");

console.log("1) Allowed call: Open-Meteo");
const allowed = (await fetch(
  "https://api.open-meteo.com/v1/forecast?latitude=37.7793&longitude=-122.4193&current=temperature_2m",
  {
    conduit: {
      toolId: "https://api.open-meteo.com",
      meta: { stage: "weather" },
    },
  },
)) as ConduitFetchResponse;
const allowedCall = allowed.conduit.call;

if (allowedCall.data.response) {
  console.log(" -> status", allowedCall.data.response.status);
} else {
  console.log(` -> completed without upstream response (status: ${allowedCall.status})`);
}

console.log("2) Blocked call: example.org (should fail)");
try {
  await fetch("https://example.org", {
    conduit: {
      toolId: "https://example.org",
      meta: { stage: "blocked_test" },
    },
  });
  console.log(" -> unexpectedly succeeded");
} catch (error) {
  if (error instanceof ConduitFetchError) {
    console.log(" -> gateway blocked call:", error.call?.status, error.call?.data);
  } else {
    console.log(" -> unexpected error", error);
  }
}
