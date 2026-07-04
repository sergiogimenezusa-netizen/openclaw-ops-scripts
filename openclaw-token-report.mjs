#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { OPENCLAW_HOME, loadJson } from "./openclaw-ops-lib.mjs";

const config = loadJson(path.join(OPENCLAW_HOME, "openclaw.json"), {});
const configuredAgents = (config.agents?.list || []).map((agent) => agent.id);
const defaultAgents = ["main", "diane", "ada-tech", "ada-teacher"];
const roots = Array.from(
  new Set(configuredAgents.length ? configuredAgents : defaultAgents),
).map((agentId) => path.join(OPENCLAW_HOME, "agents", agentId, "sessions"));

const byDay = {};
const byAgent = {};
const byModel = {};
const top = [];
let records = 0;

function add(map, key, usage) {
  map[key] ??= { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  map[key].turns += 1;
  map[key].input += usage.input || 0;
  map[key].output += usage.output || 0;
  map[key].cacheRead += usage.cacheRead || 0;
  map[key].cacheWrite += usage.cacheWrite || 0;
  map[key].total += usage.totalTokens || usage.total || 0;
}

function print(title, map) {
  console.log(`\n${title}`);
  for (const [key, value] of Object.entries(map).sort()) {
    console.log(
      `${key}\tturns=${value.turns}\tinput=${value.input}\toutput=${value.output}` +
        `\tcacheRead=${value.cacheRead}\tcacheWrite=${value.cacheWrite}\ttotal=${value.total}`,
    );
  }
}

for (const root of roots) {
  if (!fs.existsSync(root)) continue;
  const agent = root.split("/")[4];
  for (const name of fs.readdirSync(root)) {
    if (!name.endsWith(".jsonl")) continue;
    const file = path.join(root, name);
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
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

      records += 1;
      const rawTimestamp = message.timestamp || event.timestamp;
      const day =
        typeof rawTimestamp === "number"
          ? new Date(rawTimestamp).toISOString().slice(0, 10)
          : String(rawTimestamp || "unknown").slice(0, 10);
      const model = message.model || "unknown";
      const record = {
        agent,
        file: name,
        day,
        model,
        input: usage.input || 0,
        output: usage.output || 0,
        cacheRead: usage.cacheRead || 0,
        cacheWrite: usage.cacheWrite || 0,
        total: usage.totalTokens || usage.total || 0,
      };

      add(byDay, day, record);
      add(byAgent, agent, record);
      add(byModel, model, record);
      top.push(record);
    }
  }
}

console.log(`usage_records ${records}`);
print("BY_DAY", byDay);
print("BY_AGENT", byAgent);
print("BY_MODEL", byModel);

console.log("\nTOP_TOTAL_TURNS");
top
  .sort((a, b) => b.total - a.total)
  .slice(0, 12)
  .forEach((record) => {
    console.log(
      `${record.day}\t${record.agent}\t${record.model}` +
        `\tinput=${record.input}\toutput=${record.output}` +
        `\tcacheRead=${record.cacheRead}\ttotal=${record.total}\t${record.file}`,
    );
  });
