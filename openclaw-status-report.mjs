#!/usr/bin/env node
import { gatherOpsState } from "./openclaw-ops-lib.mjs";

const state = gatherOpsState();

function printIssues(issues) {
  if (!issues.length) {
    console.log("Issues: none");
    return;
  }
  console.log("Issues:");
  for (const issue of issues) {
    console.log(`- ${issue.severity.toUpperCase()} ${issue.code}: ${issue.message}`);
  }
}

console.log("OpenClaw Status Report");
console.log(`Checked at: ${state.checkedAt}`);
console.log("");
console.log(
  `Gateway: probe=${state.gateway.probeOk ? "ok" : "fail"} listener=${state.gateway.liveListener ? "present" : "missing"} port=${state.gateway.port}`,
);
console.log(
  `supervisor: active=${state.systemd.activeSupervisor} user=${state.systemd.user.activeState}/${state.systemd.user.subState} system=${state.systemd.system.activeState}/${state.systemd.system.subState}`,
);
console.log("");
console.log("Models:");
for (const [agentId, model] of Object.entries(state.models.agents)) {
  console.log(
    `- ${agentId}: primary=${model.primary || "none"} fallbacks=${(model.fallbacks || []).join(",") || "none"}`,
  );
}
console.log("");
console.log("Auth profiles:");
console.log(`- openai-codex main profile: ${state.auth.requiredProfiles.openaiCodex ? "present" : "missing"}`);
console.log(`- deepseek fallback profile: ${state.auth.requiredProfiles.deepseek ? "present" : "missing"}`);
console.log("");
printIssues(state.issues);
