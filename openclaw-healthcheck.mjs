#!/usr/bin/env node
import { gatherOpsState } from "./openclaw-ops-lib.mjs";

const state = gatherOpsState();
const criticalCount = state.issues.filter((issue) => issue.severity === "critical").length;

console.log(JSON.stringify(state, null, 2));

if (criticalCount > 0) {
  process.exitCode = 2;
}
