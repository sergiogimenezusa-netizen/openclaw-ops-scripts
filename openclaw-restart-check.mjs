#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { gatherOpsState } from "./openclaw-ops-lib.mjs";

const serviceName = "openclaw.service";

function run(command, args = []) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const startedAt = new Date().toISOString();
const summary = {
  startedAt,
  service: serviceName,
  restartIssued: false,
  systemctlStatus: null,
  gatewayStatus: null,
  ok: false,
};

try {
  run("systemctl", ["restart", serviceName]);
  summary.restartIssued = true;
} catch (error) {
  summary.error = {
    step: "restart",
    message: String(error.stderr || error.message || error),
  };
  console.log(JSON.stringify(summary, null, 2));
  process.exit(2);
}

sleep(5000);

try {
  summary.systemctlStatus = run("systemctl", ["status", serviceName, "--no-pager", "--lines=30"]);
} catch (error) {
  summary.systemctlStatus = String(error.stdout || error.stderr || error.message || error);
}

summary.gatewayStatus = gatherOpsState();
summary.ok =
  summary.gatewayStatus.systemd.activeSupervisor === "system" &&
  summary.gatewayStatus.systemd.system.activeState === "active" &&
  summary.gatewayStatus.gateway.probeOk &&
  summary.gatewayStatus.gateway.liveListener;

console.log(JSON.stringify(summary, null, 2));

if (!summary.ok) {
  process.exitCode = 2;
}
