import { buildStandupDigest } from "../src/lib/standup.ts";

const digest = await buildStandupDigest(undefined, undefined, { inProcess: false });
console.log(digest.text ?? "No stalled cards.");
