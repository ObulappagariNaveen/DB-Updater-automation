const defaults = {
  apiUrl: "http://hub-log10.lgtc-prd.valmo.in/log10/update/mutation",
  tableName: "network_metadata",
  idColumn: "id",
  updateRows: [{ column: "is_active", value: "0" }],
  batchSize: "50",
  removeDuplicates: true,
  idsInput: "81478\n81479\n81480",
};

const AUTH_STORE_KEY = "bulk-db-update-auth-v1";

const fields = {
  apiUrl: document.querySelector("#apiUrl"),
  tableName: document.querySelector("#tableName"),
  idColumn: document.querySelector("#idColumn"),
  updateRows: document.querySelector("#updateRows"),
  batchSize: document.querySelector("#batchSize"),
  removeDuplicates: document.querySelector("#removeDuplicates"),
  idsInput: document.querySelector("#idsInput"),
  batchNumber: document.querySelector("#batchNumber"),
  apiToken: document.querySelector("#apiToken"),
  apiTokenId: document.querySelector("#apiTokenId"),
  apiCookie: document.querySelector("#apiCookie"),
  curlImport: document.querySelector("#curlImport"),
  localServerUrl: document.querySelector("#localServerUrl"),
  loginUrl: document.querySelector("#loginUrl"),
  loginUsername: document.querySelector("#loginUsername"),
  loginPassword: document.querySelector("#loginPassword"),
  loginDeviceId: document.querySelector("#loginDeviceId"),
  loginCurlImport: document.querySelector("#loginCurlImport"),
  requestDelay: document.querySelector("#requestDelay"),
  stopOnFailure: document.querySelector("#stopOnFailure"),
  executeConfirm: document.querySelector("#executeConfirm"),
};

const output = {
  updateSummary: document.querySelector("#updateSummary"),
  flowSummary: document.querySelector("#flowSummary"),
  validCount: document.querySelector("#validCount"),
  batchCount: document.querySelector("#batchCount"),
  duplicateCount: document.querySelector("#duplicateCount"),
  invalidCount: document.querySelector("#invalidCount"),
  processedCount: document.querySelector("#processedCount"),
  rowsAffectedCount: document.querySelector("#rowsAffectedCount"),
  successBatchCount: document.querySelector("#successBatchCount"),
  failedBatchCount: document.querySelector("#failedBatchCount"),
  parseStatus: document.querySelector("#parseStatus"),
  selectedBatchLabel: document.querySelector("#selectedBatchLabel"),
  batchRange: document.querySelector("#batchRange"),
  batchSizeLabel: document.querySelector("#batchSizeLabel"),
  batchIdsPreview: document.querySelector("#batchIdsPreview"),
  requestPreview: document.querySelector("#requestPreview"),
  issuesList: document.querySelector("#issuesList"),
  commandPreview: document.querySelector("#commandPreview"),
  serverStatus: document.querySelector("#serverStatus"),
  confirmHint: document.querySelector("#confirmHint"),
  executeReadiness: document.querySelector("#executeReadiness"),
  dryRunBtn: document.querySelector("#dryRunBtn"),
  executeBtn: document.querySelector("#executeBtn"),
  runStatus: document.querySelector("#runStatus"),
  runLogText: document.querySelector("#runLogText"),
  authImportStatus: document.querySelector("#authImportStatus"),
  loginStatus: document.querySelector("#loginStatus"),
  clientDebugStatus: document.querySelector("#clientDebugStatus"),
  runProgress: document.querySelector("#runProgress"),
  progressText: document.querySelector("#progressText"),
  resultRows: document.querySelector("#resultRows"),
};

let currentPlan = null;
let serverReady = false;
let running = false;
let runStats = {
  processedIds: 0,
  rowsAffected: 0,
  successBatches: 0,
  failedBatches: 0,
};

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function authSummaryText(savedAt = "") {
  const suffix = savedAt ? ` at ${savedAt}` : "";
  return `Auth saved for today${suffix}`;
}

function saveDailyAuth() {
  const token = fields.apiToken.value.trim();
  const tokenId = fields.apiTokenId.value.trim();
  const cookie = fields.apiCookie.value.trim();

  if (!token && !tokenId && !cookie) {
    localStorage.removeItem(AUTH_STORE_KEY);
    return;
  }

  localStorage.setItem(
    AUTH_STORE_KEY,
    JSON.stringify({
      date: todayKey(),
      savedAt: new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
      token,
      tokenId,
      cookie,
    }),
  );
}

function loadDailyAuth() {
  try {
    const raw = localStorage.getItem(AUTH_STORE_KEY);
    if (!raw) {
      output.authImportStatus.textContent = "Paste auth once per day";
      return;
    }

    const stored = JSON.parse(raw);
    if (stored.date !== todayKey()) {
      localStorage.removeItem(AUTH_STORE_KEY);
      output.authImportStatus.textContent = "Yesterday's auth expired; paste today's token";
      return;
    }

    fields.apiToken.value = stored.token || "";
    fields.apiTokenId.value = stored.tokenId || "";
    fields.apiCookie.value = stored.cookie || "";
    output.authImportStatus.textContent = authSummaryText(stored.savedAt);
  } catch {
    localStorage.removeItem(AUTH_STORE_KEY);
    output.authImportStatus.textContent = "Stored auth could not be read";
  }
}

function clearStoredAuth() {
  localStorage.removeItem(AUTH_STORE_KEY);
}

function apiBase() {
  return fields.localServerUrl.value.trim().replace(/\/$/, "");
}

function serverCandidates() {
  const candidates = [];
  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    candidates.push(window.location.origin);
  }
  const configured = apiBase();
  if (configured) {
    candidates.push(configured);
  }
  candidates.push("http://127.0.0.1:8767");
  candidates.push("http://localhost:8767");
  candidates.push("http://127.0.0.1:8766");
  candidates.push("http://localhost:8766");
  return [...new Set(candidates.filter(Boolean))];
}

function preferPageServer() {
  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    fields.localServerUrl.value = window.location.origin;
  }
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-IN").format(value);
}

function shellArg(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function parseCurlAuth(rawCurl) {
  const result = {
    apiUrl: "",
    token: "",
    tokenId: "",
    cookie: "",
    deviceId: "",
    username: "",
    password: "",
    jsonBody: null,
  };

  const urlMatch =
    rawCurl.match(/--url\s+(['"])(https?:\/\/.*?)\1/i) ||
    rawCurl.match(/curl(?:\s+-X\s+\S+)?\s+(['"])(https?:\/\/.*?)\1/i) ||
    rawCurl.match(/(https?:\/\/[^\s'"]+)/i);

  if (urlMatch) {
    result.apiUrl = urlMatch[2] || urlMatch[1];
  }

  const headerRegex = /(?:--header|-H)\s+(['"])(.*?)\1/gis;
  let match = headerRegex.exec(rawCurl);
  while (match) {
    const header = match[2].trim();
    const separator = header.indexOf(":");
    if (separator > -1) {
      const name = header.slice(0, separator).trim().toLowerCase();
      const value = header.slice(separator + 1).trim();

      if (name === "token") {
        result.token = value;
      } else if (name === "tokenid") {
        result.tokenId = value;
      } else if (name === "cookie") {
        result.cookie = value;
      } else if (name === "deviceid") {
        result.deviceId = value;
      }
    }
    match = headerRegex.exec(rawCurl);
  }

  const dataMatch = rawCurl.match(/(?:--data|--data-raw|-d)\s+(['"])([\s\S]*?)\1/i);
  if (dataMatch) {
    try {
      const body = JSON.parse(dataMatch[2]);
      result.jsonBody = body;
      if (body.username !== undefined) {
        result.username = String(body.username);
      }
      if (body.password !== undefined) {
        result.password = String(body.password);
      }
    } catch {
      // Ignore non-JSON curl bodies.
    }
  }

  return result;
}

function isLoginUrl(url) {
  return /\/login(?:$|\?)/i.test(url || "");
}

function importCurlAuth() {
  const parsed = parseCurlAuth(fields.curlImport.value);
  const imported = [];

  if (parsed.apiUrl && !isLoginUrl(parsed.apiUrl)) {
    fields.apiUrl.value = parsed.apiUrl;
    imported.push("API URL");
  }
  if (parsed.token) {
    fields.apiToken.value = parsed.token;
    imported.push("token");
  }
  if (parsed.tokenId) {
    fields.apiTokenId.value = parsed.tokenId;
    imported.push("tokenId");
  }
  if (parsed.cookie) {
    fields.apiCookie.value = parsed.cookie;
    imported.push("Cookie");
  }
  if (parsed.jsonBody && parsed.jsonBody.tableName) {
    fields.tableName.value = parsed.jsonBody.tableName;
    imported.push("table");
  }
  if (parsed.jsonBody && parsed.jsonBody.updates && typeof parsed.jsonBody.updates === "object") {
    setUpdateRows(
      Object.entries(parsed.jsonBody.updates).map(([column, value]) => ({
        column,
        value: String(value),
      })),
    );
    imported.push("updates");
  }
  if (parsed.jsonBody && Array.isArray(parsed.jsonBody.whereConditions)) {
    const idCondition = parsed.jsonBody.whereConditions.find((condition) => Array.isArray(condition.value));
    if (idCondition) {
      fields.idColumn.value = idCondition.column || fields.idColumn.value;
      fields.idsInput.value = idCondition.value.join("\n");
      imported.push("IDs");
    }
  }

  if (parsed.token || parsed.tokenId || parsed.cookie) {
    saveDailyAuth();
  }

  output.authImportStatus.textContent = imported.length
    ? `${authSummaryText()} after importing ${imported.join(", ")}`
    : "No update curl details found";
  render();
}

function clearAuth() {
  fields.apiToken.value = "";
  fields.apiTokenId.value = "";
  fields.apiCookie.value = "";
  fields.curlImport.value = "";
  clearStoredAuth();
  output.authImportStatus.textContent = "Auth cleared";
  render();
}

function importLoginCurl() {
  const parsed = parseCurlAuth(fields.loginCurlImport.value);
  const imported = [];

  if (parsed.apiUrl) {
    fields.loginUrl.value = parsed.apiUrl;
    imported.push("login URL");
  }
  if (parsed.username) {
    fields.loginUsername.value = parsed.username;
    imported.push("username");
  }
  if (parsed.password) {
    fields.loginPassword.value = parsed.password;
    imported.push("password");
  }
  if (parsed.deviceId) {
    fields.loginDeviceId.value = parsed.deviceId;
    imported.push("deviceId");
  }
  if (parsed.token) {
    fields.apiToken.value = parsed.token;
    imported.push("bootstrap token");
  }
  if (parsed.tokenId) {
    fields.apiTokenId.value = parsed.tokenId;
    imported.push("bootstrap tokenId");
  }
  if (parsed.cookie) {
    fields.apiCookie.value = parsed.cookie;
    imported.push("Cookie");
  }

  if (parsed.token || parsed.tokenId || parsed.cookie) {
    saveDailyAuth();
  }

  output.loginStatus.textContent = imported.length ? `Imported ${imported.join(", ")}` : "No login details found";
  render();
}

function loginPayload() {
  return {
    loginUrl: fields.loginUrl.value.trim(),
    username: fields.loginUsername.value.trim(),
    password: fields.loginPassword.value,
    deviceId: fields.loginDeviceId.value.trim(),
    token: fields.apiToken.value.trim(),
    tokenId: fields.apiTokenId.value.trim(),
    cookie: fields.apiCookie.value.trim(),
  };
}

async function loginAndFillAuth() {
  const payload = loginPayload();
  if (!payload.loginUrl || !payload.username || !payload.password) {
    output.loginStatus.textContent = "Enter login URL, username, and password";
    return;
  }

  output.loginStatus.textContent = "Logging in";
  try {
    const response = await fetch(`${apiBase()}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json();

    if (!response.ok || !body.ok) {
      output.loginStatus.textContent = body.error || `Login failed HTTP ${response.status}`;
      return;
    }

    const imported = [];
    if (body.token) {
      fields.apiToken.value = body.token;
      imported.push("token");
    }
    if (body.tokenId) {
      fields.apiTokenId.value = body.tokenId;
      imported.push("tokenId");
    }
    if (body.cookie) {
      fields.apiCookie.value = body.cookie;
      imported.push("Cookie");
    }

    saveDailyAuth();

    output.loginStatus.textContent = imported.length
      ? `Login filled ${imported.join(", ")} and saved auth for today`
      : "Login succeeded, but token/tokenId were not found in response";
    render();
  } catch (error) {
    output.loginStatus.textContent = error.message;
  }
}

function safePlanMeta(plan, execute = false) {
  const phrase = confirmationPhrase(plan);
  return {
    execute,
    apiUrl: plan.apiUrl,
    tableName: plan.tableName,
    idCount: plan.validIds.length,
    updateColumns: plan.updateRows.map((row) => row.column),
    tokenPresent: Boolean(fields.apiToken.value.trim()),
    tokenIdPresent: Boolean(fields.apiTokenId.value.trim()),
    confirmationExpected: phrase,
    confirmationMatches: fields.executeConfirm.value.trim() === phrase,
    serverReady,
  };
}

async function sendClientEvent(action, detail = {}) {
  try {
    await fetch(`${apiBase()}/api/client-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, detail }),
    });
    output.clientDebugStatus.textContent = `${action} captured`;
  } catch (error) {
    output.clientDebugStatus.textContent = `Server event failed: ${error.message}`;
  }
}

async function pingServer() {
  output.clientDebugStatus.textContent = "Pinging server";
  await checkServer();
  await sendClientEvent("ping", { serverReady });
  output.runStatus.textContent = serverReady ? "Server reachable" : "Server not reachable";
}

function parseIds(rawInput) {
  const matches = rawInput.match(/\d+/g) || [];
  const parsed = [];
  const seen = new Set();
  const duplicates = [];

  matches.forEach((token) => {
    const id = Number(token);
    if (!Number.isSafeInteger(id)) {
      return;
    }

    if (seen.has(id)) {
      duplicates.push(id);
    }

    seen.add(id);
    parsed.push(id);
  });

  return { parsed, invalid: [], duplicates };
}

function toBatches(ids, size) {
  const batches = [];
  for (let index = 0; index < ids.length; index += size) {
    batches.push(ids.slice(index, index + size));
  }
  return batches;
}

function syncRemoveButtons() {
  const rows = fields.updateRows.querySelectorAll(".update-row");
  rows.forEach((row) => {
    row.querySelector(".remove-update-btn").disabled = rows.length === 1;
  });
}

function addUpdateRow(column = "", value = "") {
  const row = document.createElement("div");
  row.className = "update-row";
  row.innerHTML = `
    <label>
      Column
      <input class="update-column" />
    </label>
    <label>
      New value
      <input class="update-value" />
    </label>
    <button type="button" class="remove-update-btn" title="Remove update column" aria-label="Remove update column">Remove</button>
  `;
  row.querySelector(".update-column").value = column;
  row.querySelector(".update-value").value = value;
  fields.updateRows.append(row);
  syncRemoveButtons();
}

function setUpdateRows(rows) {
  fields.updateRows.textContent = "";
  rows.forEach((row) => addUpdateRow(row.column, row.value));
  if (!rows.length) {
    addUpdateRow();
  }
  syncRemoveButtons();
}

function readUpdateRows() {
  return Array.from(fields.updateRows.querySelectorAll(".update-row")).map((row, index) => ({
    index: index + 1,
    column: row.querySelector(".update-column").value.trim(),
    value: row.querySelector(".update-value").value.trim(),
  }));
}

function buildUpdateConfig() {
  const rows = readUpdateRows();
  const usedColumns = new Set();
  const duplicateColumns = [];
  const invalidRows = [];
  const validRows = [];
  const updates = {};

  rows.forEach((row) => {
    if (!row.column && !row.value) {
      return;
    }

    if (!row.column) {
      invalidRows.push(row.index);
      return;
    }

    if (usedColumns.has(row.column)) {
      duplicateColumns.push(row.column);
    }

    usedColumns.add(row.column);
    validRows.push(row);
    updates[row.column] = row.value;
  });

  return { rows, validRows, updates, invalidRows, duplicateColumns };
}

function buildRequest(batchIds, plan = currentPlan) {
  return {
    operation: "UPDATE",
    tableName: plan.tableName,
    updates: plan.updates,
    whereConditions: [
      {
        column: plan.idColumn,
        operator: "IN",
        value: batchIds,
      },
    ],
  };
}

function buildPlan() {
  const parsedIds = parseIds(fields.idsInput.value);
  const batchSize = Math.min(Math.max(Number(fields.batchSize.value) || 50, 1), 50);
  const updateConfig = buildUpdateConfig();
  fields.batchSize.value = String(batchSize);

  const validIds = fields.removeDuplicates.checked ? [...new Set(parsedIds.parsed)] : parsedIds.parsed;
  const batches = toBatches(validIds, batchSize);
  const rawSelectedBatch = Number(fields.batchNumber.value) || 1;
  const selectedBatch = Math.min(Math.max(rawSelectedBatch, 1), Math.max(batches.length, 1));
  fields.batchNumber.value = String(selectedBatch);
  fields.batchNumber.max = String(Math.max(batches.length, 1));

  return {
    apiUrl: fields.apiUrl.value.trim(),
    tableName: fields.tableName.value.trim(),
    idColumn: fields.idColumn.value.trim(),
    updateRows: updateConfig.validRows,
    updates: updateConfig.updates,
    invalidUpdateRows: updateConfig.invalidRows,
    duplicateUpdateColumns: updateConfig.duplicateColumns,
    batchSize,
    removeDuplicates: fields.removeDuplicates.checked,
    validIds,
    invalid: parsedIds.invalid,
    duplicates: parsedIds.duplicates,
    batches,
    selectedBatch,
  };
}

function formatUpdate(row) {
  return `${row.column}=${row.value === "" ? "(blank)" : row.value}`;
}

function renderSummary(plan) {
  const updateText = plan.updateRows.length
    ? plan.updateRows.map(formatUpdate).join(", ")
    : "no update columns";

  output.updateSummary.textContent = `${plan.tableName || "table"}: set ${updateText}`;
  output.flowSummary.textContent = `${formatNumber(plan.validIds.length)} IDs / ${plan.batchSize} per call = ${formatNumber(plan.batches.length)} API calls`;
  output.validCount.textContent = formatNumber(plan.validIds.length);
  output.batchCount.textContent = formatNumber(plan.batches.length);
  output.duplicateCount.textContent = formatNumber(plan.duplicates.length);
  output.invalidCount.textContent = formatNumber(plan.invalid.length);

  if (plan.invalid.length) {
    output.parseStatus.textContent = "Fix invalid values";
  } else if (!plan.validIds.length) {
    output.parseStatus.textContent = "Waiting for IDs";
  } else {
    output.parseStatus.textContent = `${formatNumber(plan.validIds.length)} clean IDs`;
  }
}

function renderRunStats() {
  output.processedCount.textContent = formatNumber(runStats.processedIds);
  output.rowsAffectedCount.textContent = formatNumber(runStats.rowsAffected);
  output.successBatchCount.textContent = formatNumber(runStats.successBatches);
  output.failedBatchCount.textContent = formatNumber(runStats.failedBatches);
}

function renderBatchPreview(plan) {
  const batch = plan.batches[plan.selectedBatch - 1] || [];
  const firstId = batch[0];
  const lastId = batch[batch.length - 1];

  output.selectedBatchLabel.textContent = `Batch ${formatNumber(plan.selectedBatch)} of ${formatNumber(plan.batches.length)}`;
  output.batchSizeLabel.textContent = `${formatNumber(batch.length)} IDs`;
  output.batchRange.textContent = batch.length ? `IDs ${firstId} to ${lastId}` : "No IDs selected";
  output.batchIdsPreview.value = batch.join("\n");
}

function addIssue(type, title, body) {
  const issue = document.createElement("div");
  issue.className = `issue ${type}`;

  const strong = document.createElement("strong");
  strong.textContent = title;

  const text = document.createElement("span");
  text.textContent = body;

  issue.append(strong, text);
  output.issuesList.append(issue);
}

function renderIssues(plan) {
  output.issuesList.textContent = "";

  if (!plan.tableName) {
    addIssue("error", "Missing table", "Add the table name before preparing a request.");
  }
  if (isLoginUrl(plan.apiUrl)) {
    addIssue("error", "API URL is login URL", "Use the DB update API URL, not the Hydra login URL.");
  }
  if (!plan.idColumn) {
    addIssue("error", "Missing ID column", "Add the column used for WHERE id IN (...).");
  }
  if (!plan.updateRows.length) {
    addIssue("error", "Missing update columns", "Add at least one update column and value.");
  }
  if (plan.invalidUpdateRows.length) {
    addIssue("error", "Update row missing column", `Rows ${plan.invalidUpdateRows.join(", ")} have a value but no column name.`);
  }
  if (plan.duplicateUpdateColumns.length) {
    addIssue("error", "Duplicate update columns", [...new Set(plan.duplicateUpdateColumns)].join(", "));
  }
  if (!plan.validIds.length) {
    addIssue("warning", "No IDs pasted", "Paste numeric IDs in the middle box.");
  }
  if (plan.invalid.length) {
    addIssue("error", "Invalid ID values found", plan.invalid.slice(0, 20).join(", "));
  }
  if (plan.duplicates.length) {
    addIssue("warning", "Duplicate IDs found", `${formatNumber(plan.duplicates.length)} duplicates will be removed while the checkbox is enabled.`);
  }
  if (plan.validIds.length > 0 && plan.updateRows.length > 0) {
    addIssue("ok", "Batching is ready", `${formatNumber(plan.validIds.length)} IDs will run as ${formatNumber(plan.batches.length)} API calls with ${formatNumber(plan.updateRows.length)} update columns.`);
  }
}

function renderCommand(plan) {
  const updateArgs = plan.updateRows.length
    ? plan.updateRows.map((row) => `  --update ${shellArg(`${row.column}=${row.value}`)}`).join(" \\\n")
    : "  --update 'column=value'";

  const oneLineUpdates = plan.updateRows.length
    ? plan.updateRows.map((row) => `--update ${shellArg(`${row.column}=${row.value}`)}`).join(" ")
    : "--update 'column=value'";

  output.commandPreview.textContent = [
    "# 1. Click Download clean IDs and keep the file as planned_ids.txt",
    "# 2. First run dry-run, which makes no DB updates:",
    "",
    "python3 outputs/bulk_update_by_ids.py \\",
    "  --ids-file planned_ids.txt \\",
    `  --url ${shellArg(plan.apiUrl)} \\`,
    `  --table ${shellArg(plan.tableName || "network_metadata")} \\`,
    `  --id-column ${shellArg(plan.idColumn || "id")} \\`,
    updateArgs,
    "",
    "# For 10,000 IDs with batch size 50, this becomes 200 API calls.",
    "# Real execution is intentionally commented here:",
    "# export API_TOKEN='your-token'",
    "# export API_TOKEN_ID='your-token-id'",
    "# export API_COOKIE='JSESSIONID=your-session-id'",
    `# python3 outputs/bulk_update_by_ids.py --ids-file planned_ids.txt --table ${shellArg(plan.tableName || "network_metadata")} ${oneLineUpdates} --execute`,
  ].join("\n");
}

function confirmationPhrase(plan) {
  return `UPDATE ${plan.validIds.length} IDS`;
}

function fillConfirmation() {
  currentPlan = buildPlan();
  fields.executeConfirm.value = confirmationPhrase(currentPlan);
  output.runStatus.textContent = "Confirmation filled";
  render();
}

function hasBlockingIssues(plan) {
  return (
    !plan.tableName ||
    isLoginUrl(plan.apiUrl) ||
    !plan.idColumn ||
    !plan.updateRows.length ||
    plan.invalidUpdateRows.length > 0 ||
    plan.duplicateUpdateColumns.length > 0 ||
    !plan.validIds.length ||
    plan.invalid.length > 0
  );
}

function renderExecutionState(plan) {
  const phrase = confirmationPhrase(plan);
  output.confirmHint.textContent = `For live execution, enter token, tokenId, then type ${phrase}.`;

  const readiness = [
    fields.apiToken.value.trim() ? "token OK" : "token missing",
    fields.apiTokenId.value.trim() ? "tokenId OK" : "tokenId missing",
    fields.executeConfirm.value.trim() === phrase ? "confirmation OK" : `confirmation must be ${phrase}`,
  ];
  output.executeReadiness.textContent = readiness.join(" | ");

  output.dryRunBtn.disabled = running;
  output.executeBtn.disabled = running;
}

function executeReadinessError(plan) {
  if (!fields.apiToken.value.trim()) {
    return "Enter token before execution";
  }
  if (!fields.apiTokenId.value.trim()) {
    return "Enter tokenId before execution";
  }

  const phrase = confirmationPhrase(plan);
  if (fields.executeConfirm.value.trim() !== phrase) {
    return `Type confirmation exactly: ${phrase}`;
  }

  return "";
}

function buildFullPlanJson(plan) {
  return JSON.stringify(
    {
      apiUrl: plan.apiUrl,
      mode: "preview_only",
      totalIds: plan.validIds.length,
      batchSize: plan.batchSize,
      totalApiCalls: plan.batches.length,
      tableName: plan.tableName,
      idColumn: plan.idColumn,
      updates: plan.updates,
      batches: plan.batches.map((ids, index) => ({
        batch: index + 1,
        idCount: ids.length,
        request: buildRequest(ids, plan),
      })),
    },
    null,
    2,
  );
}

function selectedRequestJson(plan) {
  const batch = plan.batches[plan.selectedBatch - 1] || [];
  return JSON.stringify(buildRequest(batch, plan), null, 2);
}

function renderRequestPreview(plan) {
  output.requestPreview.textContent = selectedRequestJson(plan);
}

function render() {
  currentPlan = buildPlan();
  renderSummary(currentPlan);
  renderBatchPreview(currentPlan);
  renderRequestPreview(currentPlan);
  renderIssues(currentPlan);
  renderCommand(currentPlan);
  renderExecutionState(currentPlan);
  syncRemoveButtons();
}

function runPayload(plan, execute) {
  return {
    execute,
    apiUrl: plan.apiUrl,
    tableName: plan.tableName,
    idColumn: plan.idColumn,
    updates: plan.updates,
    ids: plan.validIds,
    batchSize: plan.batchSize,
    delaySeconds: Math.max(Number(fields.requestDelay.value) || 0, 0),
    stopOnFailure: fields.stopOnFailure.checked,
    confirmation: fields.executeConfirm.value.trim(),
    token: fields.apiToken.value.trim(),
    tokenId: fields.apiTokenId.value.trim(),
    cookie: fields.apiCookie.value.trim(),
  };
}

function resetRunOutput(totalBatches) {
  output.resultRows.textContent = "";
  output.runProgress.value = 0;
  output.runProgress.max = Math.max(totalBatches, 1);
  output.progressText.textContent = `0 / ${formatNumber(totalBatches)} batches`;
  runStats = {
    processedIds: 0,
    rowsAffected: 0,
    successBatches: 0,
    failedBatches: 0,
  };
  renderRunStats();
}

function rowsAffectedFromEvent(event) {
  if (!event.response) {
    return 0;
  }

  try {
    const parsed = JSON.parse(event.response);
    const value = parsed?.response?.rowsAffected ?? parsed?.rowsAffected;
    return Number.isFinite(Number(value)) ? Number(value) : 0;
  } catch {
    return 0;
  }
}

function updateRunStats(event) {
  if (!event.batch) {
    return;
  }

  if (event.ok) {
    runStats.processedIds += Number(event.idCount) || 0;
    runStats.successBatches += 1;
    runStats.rowsAffected += rowsAffectedFromEvent(event);
  } else if (event.status !== "dry_run") {
    runStats.failedBatches += 1;
  }

  renderRunStats();
}

function appendResultRow(event) {
  if (!event.batch) {
    return;
  }

  const row = document.createElement("tr");
  const statusClass = event.ok ? "status-ok" : event.status === "dry_run" ? "status-warn" : "status-error";

  const batchCell = document.createElement("td");
  batchCell.textContent = `${event.batch} / ${event.totalBatches}`;

  const idsCell = document.createElement("td");
  idsCell.textContent = event.firstId === undefined ? `${event.idCount}` : `${event.firstId} - ${event.lastId} (${event.idCount})`;

  const statusCell = document.createElement("td");
  statusCell.className = statusClass;
  statusCell.textContent = event.status;

  const httpCell = document.createElement("td");
  httpCell.textContent = event.httpStatus === null || event.httpStatus === undefined ? "-" : String(event.httpStatus);

  const detailsCell = document.createElement("td");
  const rowsAffected = rowsAffectedFromEvent(event);
  if (rowsAffected) {
    detailsCell.textContent = `Rows affected: ${formatNumber(rowsAffected)}`;
  } else if (event.message || event.response) {
    detailsCell.textContent = event.message || event.response;
  } else if (event.status === "dry_run") {
    detailsCell.textContent = "Dry-run only; no remote API call";
  } else {
    detailsCell.textContent = "No response body";
  }

  row.append(batchCell, idsCell, statusCell, httpCell, detailsCell);
  output.resultRows.append(row);
}

async function runFromUi(execute) {
  if (running) {
    return;
  }

  currentPlan = buildPlan();
  output.clientDebugStatus.textContent = execute ? "Execute click captured" : "Dry-run click captured";
  sendClientEvent("run_click", safePlanMeta(currentPlan, execute));
  render();

  if (!serverReady) {
    await checkServer();
    if (!serverReady) {
      output.runStatus.textContent = "Start local server";
      sendClientEvent("run_blocked", { ...safePlanMeta(currentPlan, execute), reason: "server_not_ready" });
      return;
    }
  }

  if (hasBlockingIssues(currentPlan)) {
    output.runStatus.textContent = "Fix checks first";
    sendClientEvent("run_blocked", { ...safePlanMeta(currentPlan, execute), reason: "blocking_checks" });
    return;
  }

  if (execute) {
    const readinessError = executeReadinessError(currentPlan);
    if (readinessError) {
      output.runStatus.textContent = readinessError;
      sendClientEvent("run_blocked", { ...safePlanMeta(currentPlan, execute), reason: readinessError });
      return;
    }
  }

  running = true;
  renderExecutionState(currentPlan);
  resetRunOutput(currentPlan.batches.length);
  output.runLogText.textContent = "Run log pending";
  output.runStatus.textContent = execute ? "Executing" : "Dry-run running";

  try {
    const response = await fetch(`${apiBase()}/api/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(runPayload(currentPlan, execute)),
    });

    if (!response.ok) {
      let message = `Local server returned HTTP ${response.status}`;
      try {
        const errorBody = await response.json();
        message = errorBody.error || message;
      } catch {
        // Keep the HTTP status message when the server did not return JSON.
      }
      throw new Error(message);
    }

    if (!response.body) {
      throw new Error("Local server did not return a stream");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      lines.filter(Boolean).forEach((line) => {
        const event = JSON.parse(line);
        if (event.type === "start") {
          output.runLogText.textContent = event.logFile ? `Log: ${event.logFile}` : "Run started";
        }
        if (event.type === "batch") {
          updateRunStats(event);
          appendResultRow(event);
          output.runProgress.value = event.batch;
          output.progressText.textContent = `${formatNumber(event.batch)} / ${formatNumber(event.totalBatches)} batches`;
        }
        if (event.type === "done") {
          output.runStatus.textContent = event.failed
            ? `Stopped with failure: ${formatNumber(runStats.rowsAffected)} rows affected before stop`
            : `Complete: ${formatNumber(runStats.rowsAffected)} rows affected`;
          if (event.logFile) {
            output.runLogText.textContent = `Log: ${event.logFile}`;
          }
        }
        if (event.type === "error") {
          output.runStatus.textContent = event.message;
        }
      });
    }
  } catch (error) {
    output.runStatus.textContent = error.message;
  } finally {
    running = false;
    renderExecutionState(currentPlan);
  }
}

async function checkServer() {
  let lastError = "";
  for (const candidate of serverCandidates()) {
    try {
      const response = await fetch(`${candidate}/api/health`, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      fields.localServerUrl.value = candidate;
      serverReady = true;
      output.serverStatus.textContent = `Server ready: ${candidate}`;
      renderExecutionState(currentPlan || buildPlan());
      return;
    } catch (error) {
      lastError = `${candidate}: ${error.message}`;
    }
  }
  serverReady = false;
  output.serverStatus.textContent = "Start local server";
  output.clientDebugStatus.textContent = lastError || "Server not reachable";
  renderExecutionState(currentPlan || buildPlan());
}

function downloadFile(filename, text, type = "text/plain") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    output.parseStatus.textContent = "Copied";
  } catch {
    const scratch = document.createElement("textarea");
    scratch.value = text;
    scratch.setAttribute("readonly", "");
    scratch.style.position = "fixed";
    scratch.style.left = "-9999px";
    document.body.append(scratch);
    scratch.select();
    document.execCommand("copy");
    scratch.remove();
    output.parseStatus.textContent = "Copied";
  }
}

function resetForm() {
  fields.apiUrl.value = defaults.apiUrl;
  fields.tableName.value = defaults.tableName;
  fields.idColumn.value = defaults.idColumn;
  fields.batchSize.value = defaults.batchSize;
  fields.removeDuplicates.checked = defaults.removeDuplicates;
  fields.idsInput.value = defaults.idsInput;
  fields.apiToken.value = "";
  fields.apiTokenId.value = "";
  fields.apiCookie.value = "";
  fields.curlImport.value = "";
  clearStoredAuth();
  fields.loginUsername.value = "";
  fields.loginPassword.value = "";
  fields.loginCurlImport.value = "";
  fields.loginUrl.value = "http://hydra.lgtc-prd.valmo.in/v1/login";
  fields.loginDeviceId.value = "123123123123";
  output.authImportStatus.textContent = "Auth cleared";
  output.loginStatus.textContent = "Login details are session only";
  fields.batchNumber.value = "1";
  setUpdateRows(defaults.updateRows);
  render();
}

document.addEventListener("input", (event) => {
  if (event.target.matches("input, textarea")) {
    if (event.target === fields.apiToken || event.target === fields.apiTokenId || event.target === fields.apiCookie) {
      saveDailyAuth();
      output.authImportStatus.textContent = authSummaryText();
    }
    render();
  }
});

document.addEventListener("change", (event) => {
  if (event.target.matches("input, textarea")) {
    render();
  }
});

document.querySelector("#addUpdateBtn").addEventListener("click", () => {
  addUpdateRow();
  render();
  fields.updateRows.querySelector(".update-row:last-child .update-column").focus();
});

fields.updateRows.addEventListener("click", (event) => {
  if (!event.target.matches(".remove-update-btn")) {
    return;
  }
  event.target.closest(".update-row").remove();
  if (!fields.updateRows.querySelector(".update-row")) {
    addUpdateRow();
  }
  render();
});

document.querySelector("#previousBatchBtn").addEventListener("click", () => {
  fields.batchNumber.value = String(Math.max((Number(fields.batchNumber.value) || 1) - 1, 1));
  render();
});

document.querySelector("#nextBatchBtn").addEventListener("click", () => {
  const maxBatch = currentPlan ? currentPlan.batches.length : 1;
  fields.batchNumber.value = String(Math.min((Number(fields.batchNumber.value) || 1) + 1, Math.max(maxBatch, 1)));
  render();
});

document.querySelector("#downloadIdsBtn").addEventListener("click", () => {
  const ids = currentPlan ? currentPlan.validIds.join("\n") : "";
  downloadFile("planned_ids.txt", `${ids}\n`);
});

document.querySelector("#downloadPlanBtn").addEventListener("click", () => {
  downloadFile("bulk_update_plan.json", buildFullPlanJson(currentPlan), "application/json");
});

document.querySelector("#copyRequestBtn").addEventListener("click", () => {
  copyText(selectedRequestJson(currentPlan));
});

document.querySelector("#importCurlBtn").addEventListener("click", importCurlAuth);
document.querySelector("#clearAuthBtn").addEventListener("click", clearAuth);
document.querySelector("#importLoginCurlBtn").addEventListener("click", importLoginCurl);
document.querySelector("#loginBtn").addEventListener("click", loginAndFillAuth);
document.querySelector("#pingServerBtn").addEventListener("click", pingServer);
document.querySelector("#fillConfirmBtn").addEventListener("click", fillConfirmation);
document.querySelector("#resetBtn").addEventListener("click", resetForm);
document.querySelector("#dryRunBtn").addEventListener("click", () => runFromUi(false));
document.querySelector("#executeBtn").addEventListener("click", () => runFromUi(true));

loadDailyAuth();
preferPageServer();
render();
renderRunStats();
checkServer();
