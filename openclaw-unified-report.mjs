#!/usr/bin/env node
import { buildUnifiedReport, formatUsageMap } from "./openclaw-report-lib.mjs";

const report = buildUnifiedReport();
const usage = report.usage;
const events = report.recentEvents.events;
const severities = report.recentEvents.severities;

console.log("OpenClaw Unified Report");
console.log(`Generated: ${report.generatedAt}`);
console.log(`Overall: ${report.overall}`);
console.log("");
console.log(
  `Gateway: probe=${report.gateway.probeOk ? "ok" : "fail"} listener=${report.gateway.liveListener ? "present" : "missing"} supervisor=${report.gateway.activeSupervisor} port=${report.gateway.port}`,
);
console.log(
  `System service: ${report.gateway.systemService.activeState}/${report.gateway.systemService.subState} pid=${report.gateway.systemService.mainPid}`,
);
console.log(
  `User service: configured=${report.gateway.userServiceConfigured} state=${report.gateway.userService.activeState}/${report.gateway.userService.subState}`,
);
console.log("");
console.log("Models:");
for (const [agentId, model] of Object.entries(report.models.agents)) {
  console.log(`- ${agentId}: primary=${model.primary || "none"} fallbacks=${(model.fallbacks || []).join(",") || "none"}`);
}
console.log("");
console.log("Auth:");
console.log(`- openai-codex main profile: ${report.auth.openaiCodex ? "present" : "missing"}`);
console.log(`- deepseek fallback profile: ${report.auth.deepseek ? "present" : "missing"}`);
console.log("");
console.log(`Usage today (${usage.today}):`);
console.log(
  `- totals: turns=${usage.totals.turns} total=${usage.totals.total} input=${usage.totals.input} output=${usage.totals.output} cacheRead=${usage.totals.cacheRead}`,
);
for (const line of formatUsageMap(usage.byAgent)) {
  console.log(`- agent ${line}`);
}
console.log("");
console.log(`Recent events (24h): count=${report.recentEvents.count} critical=${severities.critical} warning=${severities.warning} info=${severities.info}`);
for (const event of events.slice(0, 6)) {
  console.log(`- ${event.severity || "info"} ${event.type}: ${event.message}`);
}
console.log("");
if (!report.currentIssues.length) {
  console.log("Current issues: none");
} else {
  console.log("Current issues:");
  for (const issue of report.currentIssues) {
    console.log(`- ${issue.severity} ${issue.code}: ${issue.message}`);
  }
}
console.log("");
console.log("JSON");
console.log(JSON.stringify(report, null, 2));
