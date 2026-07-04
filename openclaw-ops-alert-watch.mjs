#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { URLSearchParams } from "node:url";
import {
  CONFIG_PATH,
  WORKSPACE_ROOT,
  gatherOpsState,
  loadJson,
} from "./openclaw-ops-lib.mjs";

const scanScript = path.join(
  WORKSPACE_ROOT,
  "openclaw-ops-scripts/openclaw-ops-events-scan.mjs",
);
const eventsPath = path.join(WORKSPACE_ROOT, "logs/openclaw-ops-events.jsonl");
const statePath = path.join(WORKSPACE_ROOT, "memory/ops-alert-state.json");
const chatId = process.env.OPENCLAW_OPS_ALERT_CHAT_ID || "";
const fallbackThreshold = Number(process.env.OPENCLAW_OPS_FALLBACK_THRESHOLD || "2");
const fallbackWindowHours = Number(process.env.OPENCLAW_OPS_FALLBACK_WINDOW_HOURS || "6");
const startupFailureWindowHours = Number(process.env.OPENCLAW_OPS_STARTUP_FAILURE_WINDOW_HOURS || "24");

function telegramToken() {
  const config = loadJson(CONFIG_PATH, {});
  return config.channels?.telegram?.accounts?.default?.botToken;
}

function writeState(value) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, `${JSON.stringify(value, null, 2)}\n`);
}

function loadEvents() {
  try {
    return fs
      .readFileSync(eventsPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function cutoff(hours) {
  return Date.now() - hours * 60 * 60 * 1000;
}

async function sendTelegram(text) {
  const token = telegramToken();
  if (!chatId) throw new Error("No OPENCLAW_OPS_ALERT_CHAT_ID provided");
  if (!token) throw new Error("No Telegram bot token found in OpenClaw config");
  const body = new URLSearchParams({ chat_id: chatId, text });
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) throw new Error(`Telegram HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload.ok) throw new Error(`Telegram rejected message: ${JSON.stringify(payload)}`);
}

execFileSync("node", [scanScript], { encoding: "utf8" });

const opsState = gatherOpsState();
const allEvents = loadEvents();
const alertState = loadJson(statePath, {});
const now = new Date().toISOString();
const fallbackEvents = allEvents.filter(
  (event) =>
    event.type === "fallback_used_trace" &&
    new Date(event.recordedAt || event.ts).getTime() >= cutoff(fallbackWindowHours),
);
const startupFailures = allEvents.filter(
  (event) =>
    event.type === "gateway_startup_failed" &&
    new Date(event.ts).getTime() >= cutoff(startupFailureWindowHours),
);

const shouldAlertGateway =
  !opsState.gateway.probeOk || !opsState.gateway.liveListener;
const shouldAlertFallbacks = fallbackEvents.length >= fallbackThreshold;

const alertLines = [];
if (shouldAlertGateway) {
  alertLines.push("Gateway issue detected.");
  alertLines.push(`probeOk=${opsState.gateway.probeOk}`);
  alertLines.push(`liveListener=${opsState.gateway.liveListener}`);
  alertLines.push(`activeSupervisor=${opsState.systemd.activeSupervisor}`);
}
if (shouldAlertFallbacks) {
  alertLines.push(`Fallbacks in last ${fallbackWindowHours}h: ${fallbackEvents.length}`);
}
if (startupFailures.length) {
  alertLines.push(`Startup failure records in last ${startupFailureWindowHours}h: ${startupFailures.length}`);
}

const alertKey = [
  shouldAlertGateway ? "gateway" : "ok",
  shouldAlertFallbacks ? `fallbacks:${fallbackEvents.length}` : "fallbacks:ok",
  `startup:${startupFailures.length}`,
].join("|");

let sent = false;
if ((shouldAlertGateway || shouldAlertFallbacks || startupFailures.length > 0) && alertState.lastAlertKey !== alertKey) {
  await sendTelegram(["OpenClaw ops alert.", ...alertLines].join("\n"));
  sent = true;
}

writeState({
  lastRunAt: now,
  lastAlertKey: alertLines.length ? alertKey : null,
  lastSentAt: sent ? now : alertState.lastSentAt || null,
  lastSummary: {
    shouldAlertGateway,
    shouldAlertFallbacks,
    fallbackEvents: fallbackEvents.length,
    startupFailures: startupFailures.length,
  },
});

console.log(
  JSON.stringify(
    {
      ok: true,
      sent,
      alertKey: alertLines.length ? alertKey : null,
      summary: {
        shouldAlertGateway,
        shouldAlertFallbacks,
        fallbackEvents: fallbackEvents.length,
        startupFailures: startupFailures.length,
      },
    },
    null,
    2,
  ),
);
