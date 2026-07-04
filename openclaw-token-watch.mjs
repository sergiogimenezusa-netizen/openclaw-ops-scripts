#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { URLSearchParams } from "node:url";
import { CONFIG_PATH, WORKSPACE_ROOT } from "./openclaw-ops-lib.mjs";

const reportScript = path.join(
  WORKSPACE_ROOT,
  "openclaw-ops-scripts/openclaw-token-report.mjs",
);
const reportPath = path.join(
  WORKSPACE_ROOT,
  `token-usage-report-${new Date().toISOString().slice(0, 10)}.txt`,
);
const statePath = path.join(WORKSPACE_ROOT, "memory/token-watch-state.json");

const chatId = process.env.OPENCLAW_TOKEN_WATCH_CHAT_ID || "";
const dailyTotalThreshold = Number(process.env.OPENCLAW_TOKEN_WATCH_DAILY_TOTAL || "1000000");
const dailyCacheReadThreshold = Number(process.env.OPENCLAW_TOKEN_WATCH_DAILY_CACHE_READ || "800000");

function loadJson(path, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function parseToday(report) {
  const today = new Date().toISOString().slice(0, 10);
  for (const line of report.split("\n")) {
    if (!line.startsWith(`${today}\t`)) continue;
    const parts = Object.fromEntries(
      line
        .split("\t")
        .slice(1)
        .map((part) => part.split("="))
        .filter(([key, value]) => key && value),
    );
    return {
      day: today,
      turns: Number(parts.turns || 0),
      input: Number(parts.input || 0),
      output: Number(parts.output || 0),
      cacheRead: Number(parts.cacheRead || 0),
      cacheWrite: Number(parts.cacheWrite || 0),
      total: Number(parts.total || 0),
    };
  }
  return { day: today, turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function telegramToken() {
  const config = loadJson(CONFIG_PATH, {});
  return config.channels?.telegram?.accounts?.default?.botToken;
}

async function sendTelegram(text) {
  const token = telegramToken();
  if (!chatId) throw new Error("No OPENCLAW_TOKEN_WATCH_CHAT_ID provided");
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

const report = execFileSync(reportScript, { encoding: "utf8" });
fs.writeFileSync(reportPath, report);
const today = parseToday(report);
const state = loadJson(statePath, {});
const stateKey = today.day;

const exceeded =
  today.total >= dailyTotalThreshold || today.cacheRead >= dailyCacheReadThreshold;

if (exceeded && state.lastAlertDay !== stateKey) {
  await sendTelegram(
    [
      "Alerta OpenClaw tokens.",
      `Dia: ${today.day}`,
      `Total: ${today.total}`,
      `Input fresco: ${today.input}`,
      `Output: ${today.output}`,
      `Cache read: ${today.cacheRead}`,
      `Turnos: ${today.turns}`,
      `Reporte: ${reportPath}`,
    ].join("\n"),
  );
  state.lastAlertDay = stateKey;
}

state.lastRunAt = new Date().toISOString();
state.lastReportPath = reportPath;
state.lastUsage = today;
writeJson(statePath, state);

console.log(JSON.stringify({ ok: true, exceeded, usage: today, reportPath }, null, 2));
