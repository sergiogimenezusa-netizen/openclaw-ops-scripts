# OpenClaw Ops Scripts

Operator-facing scripts for checking an OpenClaw install, summarizing state,
tracking usage, and scanning recent operational events.

## Included scripts

- `openclaw-healthcheck.mjs`
- `openclaw-status-report.mjs`
- `openclaw-unified-report.mjs`
- `openclaw-token-report.mjs`
- `openclaw-token-watch.mjs`
- `finance-telegram-alert.py`
- `openclaw-ops-events-scan.mjs`
- `openclaw-ops-alert-watch.mjs`
- `openclaw-restart-check.mjs`
- shared helpers: `openclaw-ops-lib.mjs`, `openclaw-report-lib.mjs`

## Assumptions

By default the scripts assume:

- `OPENCLAW_HOME=/root/.openclaw`
- `OPENCLAW_WORKSPACE=$OPENCLAW_HOME/workspace`

Most path-sensitive values can be overridden with environment variables:

- `OPENCLAW_HOME`
- `OPENCLAW_WORKSPACE`
- `OPENCLAW_CONFIG_PATH`
- `OPENCLAW_MAIN_AUTH_PATH`
- `OPENCLAW_GATEWAY_PORT`
- `OPENCLAW_GATEWAY_LOG_PATH`
- `OPENCLAW_OPENAI_CODEX_PROFILE`
- `OPENCLAW_DEEPSEEK_PROFILE`
- `OPENCLAW_OPS_ALERT_CHAT_ID`
- `OPENCLAW_TOKEN_WATCH_CHAT_ID`
- `FINANCE_ALERT_CHAT_ID`

## Examples

```bash
node openclaw-status-report.mjs
node openclaw-unified-report.mjs
node openclaw-token-report.mjs
python3 finance-telegram-alert.py --test
```

Alerting helpers require a valid OpenClaw config with Telegram credentials and
an explicit target chat id in the environment.

## Notes

- These scripts are intentionally local-ops oriented.
- They read OpenClaw session files and service state directly.
- `openclaw-restart-check.mjs` issues a real `systemctl restart`, so treat it as
  an operator action, not a dry run.
- `finance-telegram-alert.py` reads upcoming "Pago <Servicio>" events from the
  OpenClaw calendar and sends Telegram reminders at T-3, T-1 and T-0 days.
  Requires `FINANCE_ALERT_CHAT_ID` set.
