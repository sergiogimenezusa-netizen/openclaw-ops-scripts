#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  OPENCLAW_HOME,
  WORKSPACE_ROOT,
  gatherOpsState,
  loadJson,
} from "./openclaw-ops-lib.mjs";

const config = loadJson(path.join(OPENCLAW_HOME, "openclaw.json"), {});
const configuredAgents = (config.agents?.list || []).map((agent) => agent.id);
const defaultAgents = ["main", "diane", "ada-tech", "ada-teacher"];
const sessionRoots = Array.from(
  new Set(configuredAgents.length ? configuredAgents : defaultAgents),
).map((agentId) => path.join(OPENCLAW_HOME, "agents", agentId, "sessions"));

const eventsPath = path.join(WORKSPACE_ROOT, "logs/openclaw-ops-events.jsonl");

export function loadJsonLines(filePath) {
  try {
    return fs
      .readFileSync(filePath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

export function collectTodayUsage() {
  const today = new Date().toISOString().slice(0, 10);
  const byAgent = {};
  const byModel = {};
  const totals = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

  function add(map, key, usage) {
    map[key] ??= { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    map[key].turns += 1;
    map[key].input += usage.input || 0;
    map[key].output += usage.output || 0;
    map[key].cacheRead += usage.cacheRead || 0;
    map[key].cacheWrite += usage.cacheWrite || 0;
    map[key].total += usage.totalTokens || usage.total || 0;
  }

  for (const root of sessionRoots) {
    if (!fs.existsSync(root)) continue;
    const agent = root.split("/")[4];
    for (const name of fs.readdirSync(root)) {
      if (!name.endsWith(".jsonl")) continue;
      const filePath = path.join(root, name);
      const lines = fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean);
      for (const line of lines) {
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        const message = event.message;
        const usage = message?.usage;
        if (!usage) continue;
        const rawTimestamp = message.timestamp || event.timestamp;
        const day =
          typeof rawTimestamp === "number"
            ? new Date(rawTimestamp).toISOString().slice(0, 10)
            : String(rawTimestamp || "unknown").slice(0, 10);
        if (day !== today) continue;

        const model = message.model || "unknown";
        add(byAgent, agent, usage);
        add(byModel, model, usage);
        totals.turns += 1;
        totals.input += usage.input || 0;
        totals.output += usage.output || 0;
        totals.cacheRead += usage.cacheRead || 0;
        totals.cacheWrite += usage.cacheWrite || 0;
        totals.total += usage.totalTokens || usage.total || 0;
      }
    }
  }

  return { today, totals, byAgent, byModel };
}

export function filterZeroUsageEntries(map) {
  return Object.fromEntries(
    Object.entries(map).filter(([, value]) => (value.total || value.input || value.output || value.cacheRead || value.turns) > 0),
  );
}

export function recentEvents(hours = 24) {
  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  return loadJsonLines(eventsPath)
    .filter((event) => {
      const ts = new Date(event.ts || event.recordedAt || 0).getTime();
      return Number.isFinite(ts) && ts >= cutoff;
    })
    .sort((a, b) => new Date(b.ts || b.recordedAt).getTime() - new Date(a.ts || a.recordedAt).getTime())
    .slice(0, 12);
}

export function severitySummary(events) {
  const summary = { critical: 0, warning: 0, info: 0 };
  for (const event of events) {
    if (event.severity && summary[event.severity] !== undefined) {
      summary[event.severity] += 1;
    }
  }
  return summary;
}

export function formatUsageMap(map) {
  return Object.entries(map)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}: turns=${value.turns} total=${value.total} input=${value.input} output=${value.output} cacheRead=${value.cacheRead}`);
}

export function buildUnifiedReport() {
  const ops = gatherOpsState();
  const usage = collectTodayUsage();
  usage.byAgent = filterZeroUsageEntries(usage.byAgent);
  usage.byModel = filterZeroUsageEntries(usage.byModel);
  const events = recentEvents(24);
  const severities = severitySummary(events);

  const overall =
    ops.issues.some((issue) => issue.severity === "critical")
      ? "critical"
      : ops.issues.length || severities.warning || severities.critical
        ? "warning"
        : "ok";

  return {
    generatedAt: new Date().toISOString(),
    overall,
    gateway: {
      probeOk: ops.gateway.probeOk,
      liveListener: ops.gateway.liveListener,
      port: ops.gateway.port,
      activeSupervisor: ops.systemd.activeSupervisor,
      userServiceConfigured: ops.systemd.userServiceConfigured,
      systemService: ops.systemd.system,
      userService: ops.systemd.user,
    },
    models: ops.models,
    auth: ops.auth.requiredProfiles,
    usage,
    recentEvents: {
      count: events.length,
      severities,
      events,
    },
    currentIssues: ops.issues,
  };
}
