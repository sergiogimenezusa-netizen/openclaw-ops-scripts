#!/usr/bin/env node
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { URLSearchParams } from "node:url";

const configPath = "/root/.openclaw/openclaw.json";
const chatId = process.env.OPENCLAW_BACKUP_ALERT_CHAT_ID || "871643585";

function loadJson(filePath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function telegramToken() {
  const config = loadJson(configPath, {});
  return config.channels?.telegram?.accounts?.default?.botToken;
}

function safeExec(command, args) {
  try {
    return execFileSync(command, args, { encoding: "utf8" }).trim();
  } catch (error) {
    return error?.stdout?.toString?.().trim() || error?.message || "unknown error";
  }
}

async function sendTelegram(text) {
  const token = telegramToken();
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

const status = safeExec("systemctl", ["status", "openclaw-backup.service", "--no-pager", "-n", "12"]);
const journal = safeExec("journalctl", ["-u", "openclaw-backup.service", "-n", "20", "--no-pager"]);
const backupLog = safeExec("tail", ["-n", "25", "/var/log/backup.log"]);

const text = [
  "Alerta backup OpenClaw.",
  "El backup diario fallo.",
  "",
  "Estado:",
  status.slice(0, 1200),
  "",
  "Journal reciente:",
  journal.slice(0, 2200),
  "",
  "Backup log reciente:",
  backupLog.slice(0, 1400),
].join("\n");

await sendTelegram(text);
console.log("backup failure alert sent");
