#!/usr/bin/env node
import fs from "node:fs";
import { execFileSync } from "node:child_process";

export const OPENCLAW_HOME = process.env.OPENCLAW_HOME || "/root/.openclaw";
export const WORKSPACE_ROOT =
  process.env.OPENCLAW_WORKSPACE || `${OPENCLAW_HOME}/workspace`;
export const CONFIG_PATH =
  process.env.OPENCLAW_CONFIG_PATH || `${OPENCLAW_HOME}/openclaw.json`;
export const MAIN_AUTH_PATH =
  process.env.OPENCLAW_MAIN_AUTH_PATH ||
  `${OPENCLAW_HOME}/agents/main/agent/auth-profiles.json`;
export const USER_BUS =
  process.env.DBUS_SESSION_BUS_ADDRESS || "unix:path=/run/user/0/bus";
export const USER_RUNTIME_DIR =
  process.env.XDG_RUNTIME_DIR || "/run/user/0";
export const GATEWAY_PORT = Number(process.env.OPENCLAW_GATEWAY_PORT || 18789);
export const USER_SERVICE_PATH =
  process.env.OPENCLAW_USER_SERVICE_PATH ||
  `${process.env.HOME || "/root"}/.config/systemd/user/openclaw-gateway.service`;
export const OPENAI_CODEX_PROFILE_KEY =
  process.env.OPENCLAW_OPENAI_CODEX_PROFILE || "openai-codex:default";
export const DEEPSEEK_PROFILE_KEY =
  process.env.OPENCLAW_DEEPSEEK_PROFILE || "deepseek:default";

export function loadJson(filePath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function run(command, args = [], extraEnv = {}) {
  try {
    const stdout = execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DBUS_SESSION_BUS_ADDRESS: USER_BUS,
        XDG_RUNTIME_DIR: USER_RUNTIME_DIR,
        ...extraEnv,
      },
    });
    return { ok: true, stdout: stdout.trim(), stderr: "", code: 0 };
  } catch (error) {
    return {
      ok: false,
      stdout: String(error.stdout || "").trim(),
      stderr: String(error.stderr || "").trim(),
      code: error.status ?? 1,
    };
  }
}

function parseKeyValueLines(text) {
  return Object.fromEntries(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf("=");
        if (index === -1) return [line, ""];
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
}

export function gatherOpsState() {
  const config = loadJson(CONFIG_PATH, {});
  const mainAuth = loadJson(MAIN_AUTH_PATH, {});

  const gatewayStatus = run("openclaw", ["gateway", "status", "--deep"]);
  const authList = run("openclaw", ["models", "auth", "list", "--json"]);
  const userSystemdShow = run("systemctl", [
    "--user",
    "show",
    "openclaw-gateway.service",
    "-p",
    "ActiveState",
    "-p",
    "SubState",
    "-p",
    "MainPID",
  ]);
  const systemSystemdShow = run("systemctl", [
    "show",
    "openclaw.service",
    "-p",
    "ActiveState",
    "-p",
    "SubState",
    "-p",
    "MainPID",
  ]);
  const portCheck = run("ss", ["-ltnp", `( sport = :${GATEWAY_PORT} )`]);

  const userSystemd = parseKeyValueLines(userSystemdShow.stdout);
  const systemSystemd = parseKeyValueLines(systemSystemdShow.stdout);
  const authJson = authList.ok ? JSON.parse(authList.stdout || "{}") : {};

  const gatewayText = gatewayStatus.stdout || gatewayStatus.stderr || "";
  const probeOk = gatewayText.includes("Connectivity probe: ok");
  const liveListener = portCheck.stdout.includes(`:${GATEWAY_PORT}`);
  const userState = userSystemd.ActiveState || (userSystemdShow.ok ? "unknown" : "missing");
  const systemState = systemSystemd.ActiveState || (systemSystemdShow.ok ? "unknown" : "missing");
  const serviceFailed = userState === "failed";
  const userServiceConfigured = fs.existsSync(USER_SERVICE_PATH);

  const configuredAgents = {};
  for (const agent of config.agents?.list || []) {
    configuredAgents[agent.id] = {
      primary: agent.model?.primary || null,
      fallbacks: agent.model?.fallbacks || [],
    };
  }

  const requiredProfiles = {
    deepseek: Boolean(mainAuth.profiles?.[DEEPSEEK_PROFILE_KEY]),
    openaiCodex: Boolean(mainAuth.profiles?.[OPENAI_CODEX_PROFILE_KEY]),
  };

  let activeSupervisor = "none";
  if (systemState === "active") activeSupervisor = "system";
  else if (userState === "active") activeSupervisor = "user";

  const issues = [];
  if (!probeOk) {
    issues.push({
      severity: "critical",
      code: "gateway_probe_failed",
      message: "Gateway connectivity probe did not report ok.",
    });
  }
  if (!liveListener) {
    issues.push({
      severity: "critical",
      code: "gateway_port_missing",
      message: `No live listener detected on port ${GATEWAY_PORT}.`,
    });
  }
  if (serviceFailed && liveListener) {
    issues.push({
      severity: "warning",
      code: "service_process_drift",
      message: "systemd reports failed, but a gateway-like listener is still alive.",
    });
  }
  if (systemState === "active" && userServiceConfigured) {
    issues.push({
      severity: "warning",
      code: "dual_supervisor_config",
      message: "A system OpenClaw service is active while user-systemd metadata still exists.",
    });
  }
  if (activeSupervisor === "none" && liveListener) {
    issues.push({
      severity: "warning",
      code: "unsupervised_listener",
      message: "A gateway listener exists, but no active supervisor was detected.",
    });
  }
  if (!requiredProfiles.deepseek) {
    issues.push({
      severity: "warning",
      code: "deepseek_auth_missing",
      message: "DeepSeek fallback is configured but the main auth profile is missing.",
    });
  }
  if (!requiredProfiles.openaiCodex) {
    issues.push({
      severity: "warning",
      code: "openai_codex_auth_missing",
      message: "OpenAI Codex main profile is missing from the main agent auth store.",
    });
  }

  for (const [agentId, model] of Object.entries(configuredAgents)) {
    if (!model.primary) {
      issues.push({
        severity: "warning",
        code: "agent_primary_missing",
        message: `Agent ${agentId} has no configured primary model.`,
      });
      continue;
    }
    if (!Array.isArray(model.fallbacks) || model.fallbacks.length === 0) {
      issues.push({
        severity: "warning",
        code: "agent_fallback_missing",
        message: `Agent ${agentId} has no configured fallback chain.`,
      });
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    gateway: {
      probeOk,
      liveListener,
      statusExcerpt: gatewayText.split("\n").slice(0, 24),
      port: GATEWAY_PORT,
    },
    systemd: {
      activeSupervisor,
      userServiceConfigured,
      user: {
        activeState: userState,
        subState: userSystemd.SubState || (userSystemdShow.ok ? "unknown" : "missing"),
        mainPid: userSystemd.MainPID || (userSystemdShow.ok ? "unknown" : "missing"),
      },
      system: {
        activeState: systemState,
        subState: systemSystemd.SubState || (systemSystemdShow.ok ? "unknown" : "missing"),
        mainPid: systemSystemd.MainPID || (systemSystemdShow.ok ? "unknown" : "missing"),
      },
    },
    auth: {
      summary: authJson,
      requiredProfiles,
    },
    models: {
      defaults: config.agents?.defaults?.model || {},
      agents: configuredAgents,
    },
    issues,
  };
}
