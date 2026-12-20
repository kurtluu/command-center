import { buildStandupDigest } from "../src/lib/standup.ts";

const digest = await buildStandupDigest();
console.log(digest.text ?? "No stalled cards.");
