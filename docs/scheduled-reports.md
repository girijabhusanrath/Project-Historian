# Scheduled Excel Reports

Scheduled reports are backend JSON definitions. They are not created in the UI or stored as editable report definitions in PostgreSQL.

Two independent processes are required:

```text
Report Scheduler -> Kafka historian.report.jobs.v1 -> Report Worker -> Office 365 SMTP
```

The Scheduler calculates periods and creates one durable execution record. The Worker generates the XLSX and sends the email. The database unique key `(report_id, period_start, period_end)` prevents an already-created period from being sent again.

## 1. Run the PostgreSQL script manually

Run [scheduled-report-execution.sql](../sql/scheduled-report-execution.sql) once in the historian PostgreSQL database. It creates execution/audit and outbox tables only; it does not store the JSON report definitions.

## 2. Create the Kafka topic

On the Kafka server:

```powershell
& "C:\Kafka\kafka_2.13-4.3.1\bin\windows\kafka-topics.bat" `
  --bootstrap-server localhost:9092 `
  --create `
  --if-not-exists `
  --topic historian.report.jobs.v1 `
  --partitions 3 `
  --replication-factor 1 `
  --config cleanup.policy=delete `
  --config retention.ms=604800000 `
  --config max.message.bytes=1048576
```

Three partitions allow later worker scaling. The report execution table, not Kafka, is the authority that prevents duplicate delivery.

## 3. Create report configuration folder

Create the directory set by `REPORT_CONFIG_DIRECTORY`, for example:

```powershell
New-Item -ItemType Directory -Force C:\Historian\report-configs
Copy-Item .\config\scheduled-reports\bf1-shift-a.example.json C:\Historian\report-configs\bf1-shift-a.json
```

Change the example's node IDs, company email addresses, plant name, cells, headings, and set `enabled` to `true` only after it is reviewed.

Ready-to-copy disabled examples are included for [shift](../config/scheduled-reports/bf1-shift-a.example.json), [daily](../config/scheduled-reports/bf1-daily.example.json), [weekly](../config/scheduled-reports/bf1-weekly.example.json), [monthly](../config/scheduled-reports/bf1-monthly.example.json), and [quarterly](../config/scheduled-reports/bf1-quarterly.example.json) reporting. Replace every placeholder `deviceNodeId`, plant, parameter name, and email address before enabling an example.

Every report JSON file must have a unique `id`. The Scheduler validates all JSON files before it creates jobs.

## 4. Configure environment files

Copy and complete the examples:

```powershell
Copy-Item apps\report-scheduler\.env.example apps\report-scheduler\.env
Copy-Item apps\report-worker\.env.example apps\report-worker\.env
```

Set the same PostgreSQL, Kafka, and `REPORT_CONFIG_DIRECTORY` values in both files. In `apps\report-worker\.env`, set the Office 365 mailbox and app password, allowed recipient domains, fixed failure-notification address, and output directory.

`REPORT_MAIL_USER` is the fixed sender. Report JSON files control only `to`, `cc`, subject/body templates, and attachment format.

## 5. Microsoft 365 SMTP requirements

Use:

```text
Host: smtp.office365.com
Port: 587
TLS/STARTTLS: enabled
Username: REPORT_MAIL_USER
Password: REPORT_MAIL_APP_PASSWORD
```

The Microsoft 365 tenant and this mailbox must permit authenticated SMTP. If the Worker fails while starting at `transporter.verify()`, have IT verify SMTP AUTH/app-password policy for the mailbox. Do not put the app password in JSON or source control.

## 6. Run the two processes

Run each continuously as a separate NSSM/Windows service in production:

```powershell
npm run start:report-scheduler
npm run start:report-worker
```

The Scheduler polls every 30 seconds by default. The Worker consumes only `historian.report.jobs.v1`.

At Scheduler startup, the terminal log contains a `Scheduled report delivery preview` entry for every enabled report. It shows the latest due reporting period and its `sendAt` time, plus the next period and its next `sendAt` time, all in the report's `Asia/Kolkata` timezone. This is a schedule preview only; PostgreSQL execution records remain the delivery authority.

For Windows production deployment, create two separate NSSM services. Use the actual Node.js path returned by `Get-Command node` if it differs:

```powershell
nssm install HistorianReportScheduler "C:\Program Files\nodejs\node.exe" "--env-file=.env src/server.js"
nssm set HistorianReportScheduler AppDirectory "C:\Users\girij\Downloads\project historian\apps\report-scheduler"
nssm set HistorianReportScheduler Start SERVICE_AUTO_START

nssm install HistorianReportWorker "C:\Program Files\nodejs\node.exe" "--env-file=.env src/server.js"
nssm set HistorianReportWorker AppDirectory "C:\Users\girij\Downloads\project historian\apps\report-worker"
nssm set HistorianReportWorker Start SERVICE_AUTO_START

nssm start HistorianReportScheduler
nssm start HistorianReportWorker
```

## JSON rules

### Periods

- `shift`: A, B, or C, exactly eight hours. Overnight end time is allowed, such as `22:00` to `06:00`.
- `daily`: exactly one 24-hour period; `22:00` to `22:00` means today 22:00 through tomorrow 22:00.
- `weekly`: exactly seven days. Use `monday 00:00` through `sunday 23:59` with `endBoundary: "inclusiveMinute"`, or Monday 00:00 through next Monday 00:00 with `endBoundary: "exclusive"`.
- `monthly`: begins each month at `startDayOfMonth`/`startTime`. For example, `15 00:00` ends on the next month's `14 23:59` with `endBoundary: "inclusiveMinute"`. Date values are limited to 1–28 for a stable recurring schedule. A first-of-month report uses `endDayOfMonth: "lastDay"`.
- `quarterly`: uses the same day/time rule as monthly, repeating every three months from `startMonth`. For calendar quarters, use `startMonth: 1`, `startDayOfMonth: 1`, `startTime: "00:00"`, `endDayOfMonth: "lastDay"`, and `endTime: "23:59"`.

`endBoundary` is required conceptually for all periods:

```json
"endBoundary": "exclusive"
```

means the end timestamp is the first excluded timestamp (appropriate for shift boundaries such as 14:00). For an end entered as `23:59` that represents the full last minute/day, use:

```json
"endBoundary": "inclusiveMinute"
```

The configured start/end settings are validated to exactly 8 hours, 24 hours, 7 days, or one calendar reporting month. The SQL boundary remains exact and non-overlapping.

All historian SQL uses the accurate half-open interval:

```text
period_start <= data.time < period_end
```

### Sampling and output

- `sampling.type: "entire"` produces one value and must use `output.type: "cell"`.
- `sampling.type: "custom"` produces a value per bucket and must use `output.type: "table"`.
- A table must set `maximumRows`; that rectangular region is reserved so tables cannot overwrite headings, values, or derived cells.
- Raw data is intentionally not available for automated reports.
- Data operation occurs first, then arithmetic occurs.
- `countCondition.type: "between"` counts values inside its lower/upper bound. `inclusive: true` means `minimum <= value <= maximum`.
- `earlierOutput` can use only a previously listed parameter output. `cell` creates a standard Excel formula such as `=123.45+B6` in the configured result cell.
- A `derivedCells` entry with `formula` is a standard Excel formula such as `=B6+B8-B9`.
- A `derivedCells` entry without `formula` creates a labelled, blank manual-input cell. A later formula may reference it. The recipient can enter a value into that cell in Excel and Excel recalculates dependent formulas when the workbook opens.
- Configuration validation rejects overlapping cells, table overlaps, self-referencing formulas, and circular formula references among configured derived cells.

Example: `B12` is intentionally blank for a recipient to enter an adjustment. `B11` then includes that adjustment whenever Excel calculates the formula.

```json
"derivedCells": [
  {
    "id": "total-with-adjustment",
    "label": "Total with Adjustment",
    "labelCell": { "row": 11, "column": 1 },
    "valueCell": { "row": 11, "column": 2 },
    "formula": "=B6+B12",
    "labelStyle": { "bold": true, "border": "thin" },
    "valueStyle": { "numberFormat": "0.0000", "border": "thin" }
  },
  {
    "id": "manual-adjustment",
    "label": "Manual Adjustment",
    "labelCell": { "row": 12, "column": 1 },
    "valueCell": { "row": 12, "column": 2 },
    "labelStyle": { "bold": true, "backgroundColor": "#FFF2CC", "border": "thin" },
    "valueStyle": { "numberFormat": "0.0000", "backgroundColor": "#FFF2CC", "border": "thin" }
  }
]
```

### Column widths and long text

Excel has a width per column, not per individual cell. Set `workbook.columnWidths` for all columns that contain long headings or parameter names. Use `wrapText: true` in the cell style when a fixed-width cell should wrap onto more than one line.

```json
"columnWidths": [
  { "column": 1, "width": 42 },
  { "column": 2, "width": 20 }
]
```

### Blank or black layout cells

Use `workbook.staticCells` for a non-data layout cell or rectangular block. `value: null` makes it blank; set `backgroundColor` to `#000000` for a black-filled cell. The validation prevents a static-cell range from overlapping any heading, parameter result, table, or derived formula cell.

```json
"staticCells": [
  {
    "range": { "from": { "row": 4, "column": 1 }, "to": { "row": 4, "column": 6 } },
    "value": null,
    "style": { "backgroundColor": "#000000", "border": "thin" }
  }
]
```

### Dynamic templates

The filename, headings, email subject, and body support:

```text
{{reportId}}
{{reportName}}
{{plantName}}
{{periodStart}}
{{periodEnd}}
{{periodStartDate}}
{{periodEndDate}}
{{periodStartCompact}}
{{periodEndCompact}}
{{generatedAt}}
{{fileName}}
```

`fileNameTemplate` must include `{{periodStartCompact}}` or `{{periodEndCompact}}`; reports are stored under `REPORT_OUTPUT_DIRECTORY\<report-id>\`.

## Delivery behavior

The XLSX is written to a temporary file, checked against the 7 MB configured size limit, then atomically renamed to its final deterministic path. The stored execution row provides the exact attachment path; the Worker never scans a folder to select an attachment.

On failure, retries are scheduled after 3, 10, and 20 minutes. The fourth failure marks the execution `FAILED` and sends a notification to `REPORT_FAILURE_NOTIFY_TO`.

After the Worker records `EMAIL_SENDING`, it does not automatically retry after an unclean process stop. This deliberately favors preventing a duplicate business email: SMTP does not provide a transaction that can atomically send the email and update PostgreSQL. Review an `EMAIL_SENDING` row manually using its generated file path and Microsoft 365 message trace; set it to `SENT` only after confirming delivery, or to `RETRY_PENDING` only after confirming that Microsoft 365 did not accept it.

Files are retained permanently until manually deleted. If a historical file is deleted, its audit row remains and a future resend feature must report `FILE_NOT_FOUND` rather than attach another report. Setting a report JSON `enabled` flag to `false` prevents queued work that has not started from sending; the Worker records it as `CANCELLED`.

The Scheduler can catch up after an outage. It creates missing periods after the latest recorded period, up to `REPORT_SCHEDULER_MAX_BACKFILL_PERIODS` per poll. A first-ever start creates only the latest due period, so it does not generate historical reports unexpectedly.

Before a job is created, every configured node ID is checked against the configured plant in PostgreSQL. Invalid node IDs stop that report configuration before any email can be sent.
