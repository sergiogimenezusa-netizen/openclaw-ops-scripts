#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  OPENCLAW_HOME,
  WORKSPACE_ROOT,
  gatherOpsState,
  loadJson,
} from "./openclaw-ops-lib.mjs";

const statePath = path.join(WORKSPACE_ROOT, "memory/ops-events-state.json");
const outDir = path.join(WORKSPACE_ROOT, "logs");
const outPath = path.join(outDir, "openclaw-ops-events.jsonl");
const gatewayLogPath =
  process.env.OPENCLAW_GATEWAY_LOG_PATH ||
  `/tmp/openclaw/openclaw-${new Date().toISOString().slice(0, 10)}.log`;
const stabilityDir = path.join(OPENCLAW_HOME, "logs/stability");
const config = loadJson(path.join(OPENCLAW_HOME, "openclaw.json"), {});
const configuredAgents = (config.agents?.list || []).map((agent) => agent.id);
const defaultAgents = ["main", "diane", "ada-tech", "ada-teacher"];
const trajectoryAgentIds = Array.from(
  new Set(configuredAgents.length ? configuredAgents : defaultAgents),
);
const trajectoryRoots = trajectoryAgentIds.map((agentId) =>
  path.join(OPENCLAW_HOME, "agents", agentId, "sessions"),
);

function fingerprint(parts) {
  return crypto.createHash("sha1").update(parts.join("|")).digest("hex");
}

function loadText(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function tsFromStartupFailureName(filePath, stat) {
  const base = path.basename(filePath);
  const match = base.match(/openclaw-stability-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/);
  if (match) {
    const [, day, hh, mm, ss] = match;
    return `${day}T${hh}:${mm}:${ss}.000Z`;
  }
  return new Date(stat.mtimeMs).toISOString();
}

function appendEvents(events) {
  if (!events.length) return;
  fs.mkdirSync(outDir, { recursive: true });
  const payload = events.map((event) => JSON.stringify(event)).join("\n") + "\n";
  fs.appendFileSync(outPath, payload);
}

function writeState(state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
}

function* walkFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const filePath = path.join(dir, name);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) continue;
    if (!predicate(name, stat)) continue;
    yield filePath;
  }
}

const opsState = gatherOpsState();
const state = loadJson(statePath, { seenFingerprints: {} });
const seenFingerprints = state.seenFingerprints || {};
const now = new Date().toISOString();
const newEvents = [];

function remember(event) {
  const key = fingerprint([event.type, event.source, event.ts, event.message || "", event.meta?.file || ""]);
  if (seenFingerprints[key]) return;
  seenFingerprints[key] = now;
  newEvents.push({ ...event, fingerprint: key, recordedAt: now });
}

for (const issue of opsState.issues) {
  remember({
    ts: now,
    source: "healthcheck",
    type: issue.severity === "critical" ? "gateway_critical" : "gateway_warning",
    severity: issue.severity,
    message: issue.message,
    meta: { code: issue.code },
  });
}

const gatewayLog = loadText(gatewayLogPath);
for (const line of gatewayLog.split("\n")) {
  if (!line.includes("Model Fallback:")) continue;
  remember({
    ts: now,
    source: "gateway-log",
    type: "model_fallback_notice",
    severity: "warning",
    message: line.trim(),
    meta: { file: gatewayLogPath },
  });
}
for (const line of gatewayLog.split("\n")) {
  if (!line.includes("Model Fallback cleared:")) continue;
  remember({
    ts: now,
    source: "gateway-log",
    type: "model_fallback_cleared",
    severity: "info",
    message: line.trim(),
    meta: { file: gatewayLogPath },
  });
}

for (const root of trajectoryRoots) {
  for (const filePath of walkFiles(root, (name) => name.endsWith(".trajectory.jsonl"))) {
    const text = loadText(filePath);
    const matches = text.match(/"fallbackUsed":true/g);
    if (!matches?.length) continue;
    remember({
      ts: now,
      source: "trajectory",
      type: "fallback_used_trace",
      severity: "warning",
      message: `fallbackUsed=true found in ${path.basename(filePath)}`,
      meta: { file: filePath, count: matches.length },
    });
  }
}

for (const filePath of walkFiles(stabilityDir, (name) => name.includes("gateway.startup_failed"))) {
  const stat = fs.statSync(filePath);
  remember({
    ts: tsFromStartupFailureName(filePath, stat),
    source: "stability-log",
    type: "gateway_startup_failed",
    severity: "warning",
    message: `startup failure record present: ${path.basename(filePath)}`,
    meta: { file: filePath },
  });
}

appendEvents(newEvents);
writeState({ lastRunAt: now, lastOutputPath: outPath, seenFingerprints });

console.log(
  JSON.stringify(
    {
      ok: true,
      scannedAt: now,
      newEventCount: newEvents.length,
      outputPath: outPath,
      events: newEvents,
    },
    null,
    2,
  ),
);
