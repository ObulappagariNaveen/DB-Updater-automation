# DB Updater Automation

Local browser UI for safely batching DB update mutation API calls.

## Features

- Paste IDs in comma-separated, newline-separated, JSON array, or mixed text format.
- Batch updates into API calls of up to 50 IDs.
- Update one or more columns in the same request.
- Dry-run mode shows the exact request body without touching the DB.
- Execute mode streams per-batch results and rows affected.
- Daily browser-only token storage so auth survives refresh for the same day.
- Local run logs are ignored by Git and should not be committed.

## Run Locally

```bash
python3 server.py --host 127.0.0.1 --port 8767
```

Then open:

```text
http://127.0.0.1:8767/
```

If `8767` is busy, use another port and update the `Local server URL` field in the UI.

## Safety Notes

- Always run **Dry-run** first.
- Confirm the table, update columns, update values, and ID count before execution.
- Do not commit run logs, tokens, cookies, passwords, or exported auth data.

