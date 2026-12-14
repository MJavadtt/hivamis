# The master engineering brief (2026-12-12 to 12-13): technical report

The owner's "MASTER ENGINEERING PROMPT — ERP / CRM SYSTEM AUDIT, REFACTOR & PRODUCTION DEPLOYMENT" set 21
phases. This is the report Phase 21 asks for. Each change is recorded in full as an ADR in
[decisions.md](decisions.md), ADR-137 to ADR-150. This page says what was found, what was done, how it was
checked, and what remains.

## 1. Initial system audit

The audit read the code itself; nothing below is assumed.

| Part | What it is |
|---|---|
| Web | React 19, Vite, TanStack Query, Tailwind; Persian right-to-left first, English left-to-right (`apps/web`) |
| API | Fastify 5 on Node 22, TypeScript, zod validation (`apps/api`) |
| Shared contracts | `packages/contracts`: zod schemas, workflows, permissions, labels, forms, the in-app guide |
| Database | PostgreSQL, Prisma 6.19.3, 172 tables, 306 foreign keys, 140 check constraints; migrations in `apps/api/prisma/migrations` |
| Authentication | Email/password, mobile one-time code, Google; sessions in `sessions`; per-person rate limits |
| Authorisation | Permissions per role, per organisation-made role and per person (grant or deny); delegation; record visibility (ADR-127); confidential files (ADR-139/141) |
| Workflows | One engine (`src/workflow/engine.ts`) for every stateful record: guards, effects, waivers, notices; every move written to `state_transitions` and `audit_events` |
| Live updates | Postgres triggers → `/api/v1/events` (server-sent events) → the web re-reads what is on screen (roadmap #39) |
| Background jobs | pg-boss queues: reminders, digests, SLA clocks, backups of AI memory |
| Deployment | One machine, Docker Compose (`db`, `api`, `web`, `ollama`), driven by `infrastructure/hivamis` |

Kept as it was, because the brief's processes rest on it:
- the lead → sale → brief → proposal → project chain;
- the audit trail (never deleted) and the workflow engine;
- the Mizito import;
- invoicing on the companies' own forms (ADR-125);
- the metro and venues modules;
- the system administrator's full control (ADR-101/104/109).

## 2. Identified problems and 3. Root causes

| Phase | Problem as found | Root cause |
|---|---|---|
| 2 | Amounts shown without grouping, or abbreviated | No single display rule; `formatCurrency` abbreviated by default; money inputs were plain text boxes |
| 3 | The calendar opened under other parts; person pickers "did not open" | The calendar rendered inside clipped, lower-layer containers. In table-form columns, a «مسئول» column was a bare text box, not a picker |
| 4 | Lead and project looked disconnected | Already connected (lead → opportunity → brief → proposal → project, each keeping its source's id; ADR-054, 119, 136). No change was needed |
| 5 | Record-level access | Already in place (ADR-127 reach, per-person grants ADR-098, default-deny routes, isolation tests). Missing: export as its own permission (Phase 6), and confidential files (Phase 7) |
| 6 | Reports could be taken by anyone who could read them; no complete case report; history unreadable | `report.read` covered both reading and taking. No snapshot report existed. The history panel showed field keys and ids |
| 7 | No confidential documents | Every file was readable by whoever could read its record |
| 8 | No place to see one's own past work; handed-on tasks left no trace | Only «کارهای من» (open work) existed. A reassignment's audit row recorded only the state |
| 9 | No live overview for the account team; no way to ask for news | The parts existed (live stream, notes), but no page or request record brought them together |
| 10 | Task statuses one-way; one person per task; duplicate overdue alerts | The workflow had no clarify/reassign states; no co-assignee table; the reminder was not keyed by day in the organisation's time zone |
| 11 | A completed brief still showed as incomplete; three differing brief forms | The score was computed only by the forms engine; A04, N129 and the sales form each had their own fields; the brief page had no edit |
| 12 | Each list had one or two hand-made filters | No generic filtering on the server |
| 13 | Invoice numbers typed by hand, could repeat | No server-side numbering and no uniqueness check |
| 14 | A marketer could not be added while registering a customer | Only the admin list page made marketers, so leaving it lost the half-filled form |
| 15 | No updates centre or daily summary | — |
| 16 | Progress shown as a number that counted cancelled tasks | The progress rule was not defined once |

## 4. Implemented modifications

| ADR | Phase | Change | Commit |
|---|---|---|---|
| 137 | 2, 3 | Every amount grouped by «,» (`persianNumber`, `formatCurrency` full by default, `AmountInput` stores plain decimals); the calendar in a portal on the top layer; table columns get the same controls as their fields | fa8f6be |
| 138 | 10 | `CLARIFICATION_REQUESTED`, `REASSIGNED`; co-assignees (`task_members`); one overdue reminder per person per day in the organisation's time zone | b1193f7 |
| 139 | 7 | Confidential files: uploader-chosen readers, one gate for every byte served, absent from every other listing, per-file choice | 3914df2, 114583f, 18d7eba |
| 140 | 6 | `report.export` split from `report.read` (no one loses it on upgrade); the 12-part case report in PDF and Excel from one snapshot | b6962c0, 96a2a7e |
| 141 | 7 | Confidential files readable by named roles | e73145f |
| 142 | 6 | History in names: people, records, fields, steps | c05073c |
| 143 | 14 | A marketer or partner added inside customer registration | df36b84 |
| 144 | 16 | Progress = approved or closed tasks ÷ tasks not cancelled, on the list and the page | 7d3d4d9 |
| 145 | 13 | Invoice and proforma numbers given by the server | c8200c3 |
| 146 | 12 | Every list filters on its own fields on the server; saved filters | 002d9da |
| 147 | 15 | Latest project updates; a daily summary once per day | b164fad |
| 148 | 11 | A brief completed on one form; scored on every save; locked once approved | ce5f505 |
| 149 | 9 | Account monitoring, live; requests for news; notices of task moves | 504462e, 7888687 |
| 150 | 8 | «سوابق من»: one's own record of work; a handover records who had it | 778c3cc |

Phases 18–21 changed no behaviour; their work is in sections 12–17 below.

## 5. Database schema changes

Eight migrations, all additive: new tables, new columns with defaults, widened checks. No column dropped, no
data rewritten except two corrections noted below.

| Migration | What it adds |
|---|---|
| `20261212074605_task_members` | `task_members`; task states widened (`CLARIFICATION_REQUESTED`, `REASSIGNED`) |
| `20261212100000_confidential_documents` | `documents.confidential` (default false), `document_access` |
| `20261212120000_report_export` | `permission_splits` |
| `20261213090000_confidential_role_readers` | `document_role_access` |
| `20261213120000_saved_filters` | `saved_filters` |
| `20261213140000_daily_summary` | `daily_summaries`, `user_preferences` |
| `20261213160000_brief_completeness` | Recomputes each brief's stored score and missing list from its own fields (24 stale scores on production corrected; 16 complete briefs had shown as incomplete) |
| `20261213180000_task_update_requests` | `task_update_requests` |

ADR-150 changes no schema. A workflow move that changes `assigneeId` or `ownerId` now writes both values into
its audit row.

## 6. API changes

All under `/api/v1`, each behind authentication and a permission, and kept to the reader's reach.

| Route | ADR |
|---|---|
| `GET/POST/DELETE /tasks/:id/members` | 138 |
| `GET/PUT /documents/:id/access`; `confidential`, `accessUserIds`, `accessRoleCodes` on upload | 139, 141 |
| `GET /pdf/case-report/:id`, `GET /projects/:id/case-report.xlsx` | 140 |
| `names` in every `/history/...` answer | 142 |
| `POST /lead-referrers` usable from registration | 143 |
| `progress` on `GET /projects` and `GET /projects/:id` | 144 |
| `number` optional on invoice and proforma create (given by the server) | 145 |
| `f.<field>…` filters on every list; `GET /<list>/filter-fields`, `/filter-options`; `GET/POST/DELETE /saved-filters` | 146 |
| `GET /project-updates`; `GET /me/daily-summary`, `POST /me/daily-summary/seen`; preferences on `/me` | 147 |
| `POST /briefs` and `PATCH /briefs/:id` score on every save; 409 `BRIEF_LOCKED` | 148 |
| `GET /account-monitor`; `POST /tasks/:id/request-update` | 149 |
| `GET /me/history`, `GET /me/history/:section` | 150 |

Errors keep the existing shape (`{ error: { code, message, details } }`) with a Persian message and an English
one in the catalogue.

## 7. Permission architecture

- **Permissions**: 143 keys in `packages/contracts`. A route names the permissions it needs; the server refuses
  without them, whatever the screen shows.
- **Roles**: the code's roles, plus roles an organisation makes (ADR-084), with positions that grant a role.
- **Per person**: a `grant` or `deny` on top of the roles (ADR-098), and delegations recorded as such
  (ADR-018).
- **Which records** (ADR-127), applied in every query through `narrowed()` and to every read by id through
  `canSee()`:
  - one's own: what one owns, is assigned, shares or made, and what hangs off it;
  - a unit's manager: the whole unit's;
  - holders of `record.see_all`: everyone's;
  - `record.see_commercial`: every commercial record, but not other units' work.
- **Default deny**: a record out of reach answers 404, the same as one that does not exist (no IDOR); an action
  without its permission answers 403.
- **Added by the brief**:
  - `report.export`, separate from reading (ADR-140);
  - confidential files, read only by their uploader, the people and roles named, and the system administrator
    in their own right (ADR-139/141);
  - an approved brief editable only with `record.edit_all` (ADR-148);
  - the account monitor for those who hand out work (`task.assign`, ADR-149);
  - a colleague's history for whoever sees their records (ADR-150).
- **The system administrator** acts on anything, past any rule, always on the record (ADR-101/104/109). The
  administrator's credentials were verified unchanged before and after every deploy.

## 8. Workflow diagrams

Lead to project:

```mermaid
flowchart LR
  L[Lead] -->|qualify, convert| O[Opportunity]
  O --> B[Brief]
  B -->|complete, approve| P[Proposal]
  P -->|accepted| C[Contract]
  C --> PR[Project]
  PR --> T[Tasks]
  T --> D[Deliverables]
  PR -->|close| A[Closed: archived, history kept]
```

Task (ADR-138), with requests for news (ADR-149):

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> ASSIGNED: assign
  ASSIGNED --> ACCEPTED: accept
  REASSIGNED --> ACCEPTED: accept
  ASSIGNED --> CLARIFICATION_REQUESTED: request_clarification
  ACCEPTED --> CLARIFICATION_REQUESTED: request_clarification
  IN_PROGRESS --> CLARIFICATION_REQUESTED: request_clarification
  CLARIFICATION_REQUESTED --> ASSIGNED: clarify
  ACCEPTED --> IN_PROGRESS: start
  IN_PROGRESS --> BLOCKED: block
  BLOCKED --> IN_PROGRESS: start
  IN_PROGRESS --> SUBMITTED: submit
  SUBMITTED --> IN_QC: send_to_qc
  IN_QC --> REVISION_REQUIRED: qc_reject
  REVISION_REQUIRED --> IN_PROGRESS: start
  IN_QC --> APPROVED: qc_approve
  APPROVED --> CLOSED: close
  note right of REASSIGNED: reassign from any open state, to a new person who accepts afresh
```

A request for news (ADR-149): the account manager asks, and the person on the task is told at once. When that
person writes a note or moves the task, the request is answered and the asker is told.

## 9. Financial numbering algorithm (ADR-145)

1. A number left empty is given as «prefix-financial year-sequence», e.g. «F-1405-119» or «PF-1405-7».
   - The prefix is the organisation's `settings.invoiceNumberPrefix` for that kind, else `F` (invoice) or `PF`
     (proforma).
   - The year is the Jalali year of the issue date in Tehran.
2. Inside the invoice's own transaction, `pg_advisory_xact_lock(hashtext('invoice-number:<org>:<kind>'))`. One
   decision at a time per organisation and kind; the lock ends with the transaction.
3. The sequence is one more than the highest number of that exact shape already used. Numbers typed by hand or
   imported (Mizito's «F-1404-118») are kept, and never handed out again.
4. A number typed in is claimed under the same lock. If it is taken, the answer is 409
   `INVOICE_NUMBER_TAKEN`.
5. Tests issue invoices concurrently and require distinct numbers.

## 10. Reporting architecture

- **Management reports** (`/reports/executive`, `/units`, `/data-quality`, revenue): aggregated in the database
  (docs/performance.md), gated by `report.read`.
- **Taking a report away** (PDF, Excel, CSV, the attachment bundle): `report.export`, enforced by the server,
  with the buttons hidden on screen. Each copy is an `EXPORT` audit event.
- **The complete case report** (ADR-140): twelve parts read in one repeatable-read snapshot. Money appears
  only with `finance.read`, files only through the file gate, and withheld parts are named on the cover.
- **History** (ADR-142): field-level changes from the audit trail, in names, with prices and costs withheld by
  the same rule as printing.
- **Updates and monitoring**: `/project-updates` and the daily summary (ADR-147); `/account-monitor`
  (ADR-149); `/my-history` (ADR-150). All three read off the audit trail and the records, never a copy.

## 11. Notification architecture

- `notify()` (`src/mail/notify.ts`) writes a `notifications` row. A Postgres trigger announces it on the live
  stream, and the web refreshes the bell and the pages that depend on it. Phone push and the messenger bot go
  out where the person has enabled them.
- **Workflow notices** run after every move (`src/workflow/notices.ts`). The brief added:
  - the project's account manager is told when a task is handed in, blocked, asks a question, is approved,
    closed or cancelled (ADR-149);
  - a request for news is answered by a note or a move (ADR-149).
- **Once a day**:
  - the overdue reminder, per person, in the organisation's time zone (ADR-138);
  - the daily summary popup, shown once per person per Tehran day, recorded on the server (ADR-147).
- **Live pages**: every move re-reads what is on screen, at most once every 2 seconds. A notification
  re-reads the bell, «کارهای من» and the account monitor.

## 12. Testing results

On the final code (2026-12-13), run on the development machine:

| Suite | Files | Tests | Result |
|---|---:|---:|---|
| API (Vitest, real PostgreSQL) | 107 | 1027 | All pass, in one run |
| Web (Vitest, Testing Library) | 114 | 499 | All pass |
| Web production build | — | — | Passes |

No test was skipped or weakened. An earlier full run in the same day lost the local database connection
under load once (Prisma P1001, "Can't reach database server"); that file passed when rerun, and the final
run above had no such error.

The brief's required areas and where they are tested:
- **Functional**:
  - lead conversion (`002`, `082`, `096`);
  - registration with an inline marketer or partner (`027`, web `referrer-in-form`);
  - forms and brief completion (`105`, web `brief-form`);
  - assignment, reassignment and revisions (`097`, `106`, `107`, web `task-members`);
  - reporting and the case report (`099`);
  - files (`094`, `098`);
  - formatting (web `amounts-calendar`, `fa-digits`);
  - invoice numbers (`102`);
  - filters (`103`, web `list-filters`);
  - the daily popup (`104`, web `daily-summary`);
  - progress (`101`, web `project-progress`).
- **Security**:
  - cross-user and cross-organisation isolation (`007`, `037`, `039` tenant sweep, `057` read sweep);
  - role permissions and unauthorised requests (`003`, every feature test's 403/404 cases);
  - direct links to confidential files, and file download authorisation (`098`, `100`);
  - report restrictions (`099`);
  - privilege escalation (`003`, `028`, `074`).
- **Integration**:
  - notifications (`104`, `106`);
  - deadline automation (`097`);
  - activity logs (`099`, `100`, `107`);
  - live updates (`018`, web `live`);
  - transactions (`102` concurrent numbering).
- **UI**:
  - calendar layering, table-field pickers and dialogs (web `amounts-calendar`, `overlays`, `assignee-picker`);
  - right-to-left and left-to-right (web `english`, `locale`: every string has its English);
  - legibility (web `legibility`: no text below 12px);
  - filtering and pagination (web `list-filters`).
- **Performance**: section 14.

## 13. Security validation results

- Every new route refuses without a session (401, checked on production for `/account-monitor` and
  `/tasks/:id/request-update`), and without its permission (403, in the tests).
- Every new query is either scoped to the caller's organisation in its `where`, or carries a reviewed verdict
  in `scripts/tenant-sweep.reviewed.ts`. Every `findMany` has a `take`.
- A record out of reach answers 404, like a missing one. A confidential file answers 404 to anyone not named.
- On the history page (ADR-150), an item out of reach is listed by date only.
- HawkScan (dynamic scan) was **not run**: no `HAWK_API_KEY` is set on this machine.

## 14. Performance observations

Measured on 20,003 tasks in 403 projects, production build (docs/performance.md, "The master brief's pages"):
- `/project-updates`, `/projects` with progress, and `/tasks` with four filters: under 30 ms for one reader,
  under 250 ms at 50 at once.
- `/account-monitor`: about 200 ms for one reader at 16,002 open tasks. Its first version read only the first
  3,000 tasks, so its counts were wrong at that size; it now counts every one.
- Production (2026-12-13): 67 MB database; 86 people, 86 leads, 82 clients, 28 projects, 206 files, 5,978
  audit events. The largest table is the job archive (72,000 rows).

## 15. Deployment procedure

The server (`prod-kvm01`) cannot reach GitHub. Each release goes as a git bundle:

1. Check the system administrator's credential fingerprint (read only); it must be unchanged.
2. `git bundle create` from the server's commit to `main`; copy it with `scp`.
3. On the server: `git fetch ~/bundle main && git merge --ff-only FETCH_HEAD`.
4. `infrastructure/hivamis upgrade`, which:
   1. backs up the database and the files;
   2. builds the images (a failed build changes nothing that runs);
   3. restarts;
   4. lets the API apply pending migrations and bring reference data up to the code;
   5. waits until the API is ready.
5. Verify:
   - the backup line;
   - `docker compose ps` (all healthy);
   - `curl localhost:8080/health` (200);
   - the new screens' code in the served assets;
   - the latest migration;
   - the fingerprint again.

Deploys of this brief, each with its own backup (`backups/hiva-db-<stamp>.dump` and
`hiva-storage-<stamp>.tar.gz`):

| Release | Backup stamp |
|---|---|
| ADR-137 | 20261212-072924 |
| ADR-138 | 20261212-091837 |
| ADR-139 per file | 20261212-100400 |
| ADR-140 | 20261213-074615 |
| 96a2a7e | 20261213-075833 |
| ADR-141 | 20261213-085052 |
| ADR-142 | 20261213-095616 |
| ADR-143 | 20261213-100747 |
| ADR-144/145 | 20261213-112308 |
| ADR-146 | 20261213-135718 |
| ADR-147 | 20261213-142224 |
| ADR-148 | 20261213-150207 |
| ADR-149 | 20261213-152041 |
| ADR-150 and this report | in the deploy log of this release |

## 16. Backup and rollback instructions

- **Take a backup**: `infrastructure/hivamis backup` (also taken by every upgrade). Backups older than 30 days
  are pruned.
- **Check one without restoring**:
  - `docker compose exec -T db pg_restore --list < backups/hiva-db-….dump | grep -c "TABLE DATA"`
  - `tar -tzf backups/hiva-storage-….tar.gz | wc -l`

  On 2026-12-13 the ADR-149 backup listed 195 tables of data and 208 files.
- **Roll back the code**: `git checkout <previous commit>` (or `git reset --hard <commit>` on the server's
  copy), then `infrastructure/hivamis upgrade --no-backup`. Every migration in this brief is additive, so older
  code runs on the newer schema; the database needs no rollback for the code to go back.
- **Roll back the data** (only if data must return to a moment):
  `infrastructure/hivamis restore --db backups/hiva-db-<stamp>.dump --storage backups/hiva-storage-<stamp>.tar.gz --yes`.
  This replaces the database and files with that moment's; whatever was done after it is lost. It needs the
  owner's decision.
- **Orphan check** (read only, any time): `scripts/integrity-sql.ts` (docs/operations.md). Production printed
  nothing (no orphans).

## 17. Remaining issues

- **Owner's decisions**:
  - should a person keep opening a task once it has been handed on (ADR-150)?
  - a marketer is added inline only by `admin.settings` holders (ADR-143), by the owner's earlier rule.
- **Not yet tried on production with a real account**: the PDF and Excel case report (the PDF engine runs
  there; it was tested locally).
- **Filters (ADR-146, ADR-151)**: every list now filters on the server, the invoices, meeting-bookings and
  metro-bookings lists included (ADR-151, 2026-12-14). The «کارهای من» queue gathers several kinds of record,
  so it keeps its own tabs and search. There are no custom fields in the system to filter on.
- **A brief can still be sent while incomplete**. Account's approval refuses it until complete. Blocking the
  send is a one-line guard if the owner wants it.
- **Phase 17 (UX consistency)** was applied to everything built here (shared controls, the same dialogs, no
  text under 12px, right-to-left and left-to-right). The whole application was not swept again; the last full
  pass was the 2026-11 zero-learning work (ADR-111–118).
- **Phase 5**: explicit per-record sharing exists only for confidential files. Other records follow reach and
  role, which is what the visibility rule (ADR-127) asked for.
- **Past reassignments** made by a workflow move before ADR-150 cannot be recovered. Since ADR-150 each one is
  recorded.
- HawkScan needs a `HAWK_API_KEY`.
- The server copy lacks `docs/screens`; the application does not use it.
