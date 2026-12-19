# The update brief of 2026-12-16: technical report

The owner's brief had five parts:
- A. an update centre, and a once-a-day window of the system's own news;
- B. task and workflow accountability;
- C. French throughout;
- D. production deployment, then this report and a management report;
- E. the local copy brought into step with production.

Each decision is recorded in full in [decisions.md](decisions.md): ADR-152, ADR-153 and ADR-154. Work is in
commits 8804b64 and a3ccd6f. The management report is [update-brief-2026-12-16.fa.md](update-brief-2026-12-16.fa.md).

## 1. Initial system audit

What the code already had, read before building:
- **Updates:** `/project-updates` and a daily summary window of project news (ADR-147). There was no record of
  which version of the system was deployed when, beyond `system_upgrades` (the upgrade script's own log).
- **Tasks:** a workflow with ASSIGNED, ACCEPTED, CLARIFICATION_REQUESTED, REASSIGNED and the rest (ADR-138).
  Every move is in `state_transitions` and `audit_events`. Nothing recorded that a person had *seen* a task.
- **Languages:** Persian (source) and English. The contracts have a translator (`createTranslatorFor`) and
  catalogues; the web has its own catalogue on top. Documents had partial English.
- **Production:** the new server 192.168.11.2 ran 25451b4 (ADR-151), 87 migrations applied.

## 2. Identified problems and 3. Root causes

| Part | Problem | Root cause |
|---|---|---|
| A | No way to say what the system's last releases brought | Release notes lived only in commit messages and ADRs; deployment dates only in the upgrade log |
| A | The daily window showed project news; the owner meant the system's changes | ADR-147 read the brief as project updates |
| B | «سپرده‌شده» meant both «not opened» and «read and left» | No view was recorded; acceptance was the only signal |
| B | No single answer to «how long did it wait, work, get reviewed?» | Times were spread over transitions and audit rows, each page computing its own |
| B | No escalation when a task sat unanswered | The overdue digest existed; nothing watched waiting, accepting or starting |
| C | French did not exist | Only `fa` and `en` were locales |
| C | Mail, phone and messenger notices went out in Persian to everyone | Notices were stored and sent as written; the reader's `users.locale` was never read on the way out |
| C | A dossier bundle and the client's status report were Persian only | They were rendered outside the document locale |

## 4. Implemented modifications

| ADR | Part | Change |
|---|---|---|
| 152 | A | Release registry in `packages/contracts/src/releases.ts` (three languages, lines tied to permissions); deployment recorded by the running API in `release_deployments` (STARTED → SUCCEEDED, or FAILED by the next build); history taken from `system_upgrades`; `/system-updates` (latest three apart, full notes); daily window of system news once per person per organisation day, kept on the server, with an off switch |
| 153 | B | `task_events`, append-only, written by triggers from tasks, transitions, audited edits and comments; first view recorded by the task page only; explicit accept, `decline` (new move, reason required), clarification; one metrics function; `/task-accountability` with filters, sort, search, per-person view, PDF and Excel; case report sections 13 (accountability) and 14 (timeline); nine notice rules (`task_notice_rules`), each notice claimed once (`task_notices_sent`) |
| 154 | C | fr-FR catalogues (web ~4,240 phrases, server ~4,210); French dates, numbers, currency and plurals; LTR for fr/en, RTL for fa; locale kept on the account; switching keeps typed text, filters and position (`lib/carry.ts`); documents, bundles, the portal's status report, mail, phone and messenger notices in the reader's language; `docs/user-guide.fr.md` |
| — | D | The web image now carries the French guide; a test holds every guide the app reads (a3ccd6f) |

## 5. Database schema changes

Two migrations. Both only add; nothing existing changes or is removed.
- `20261216090000_release_registry`: `release_deployments` (release, build, source, status, started, deployed).
- `20261216100000_task_accountability`:
  - `task_events`, `task_notice_rules` and `task_notices_sent`;
  - four triggers (`tasks`, `state_transitions`, `audit_events`, `comments`);
  - append-only triggers refusing UPDATE, DELETE and TRUNCATE on `task_events`;
  - a backfill from what was already recorded, marked `backfilled`.

Tables: 177 (was 173 on the server).

## 6. API changes

- `GET /system-updates`; `GET /me/system-notice`, `POST /me/system-notice/seen`, `GET|PUT /me/preferences/system-notice`.
- `GET /task-accountability`, `/task-accountability/options`, `/task-accountability/report.{pdf,xlsx}`;
  `GET /tasks/:id/timeline`; `POST /tasks/:id/viewed`; `GET|PUT /task-notice-rules`.
- Task workflow: `decline`.
- `/pdf/...` and `/pdf/.../bundle` and `/portal/status-reports/:id` answer in the `Accept-Language` of the request.
- The daily summary endpoints of ADR-147 are gone; the project updates page stays.

## 7. Permission architecture

- Two new permissions, 145 in all: `system.updates` (the page and window) and `task.monitor` (the monitor).
  They are granted to roles in the contracts, not in code paths. The administrator can change them per role or per person.
- The monitor shows only tasks within the reader's reach (ADR-127).
- The report needs `report.export` as well, and each copy is logged.
- Release lines naming a permission are hidden from readers without it.

## 8. Workflow diagrams

```
ASSIGNED ──(task page shown to holder)──▶ [VIEWED recorded, state unchanged]
ASSIGNED ──accept──▶ ACCEPTED ──start──▶ IN_PROGRESS ──submit──▶ SUBMITTED ──review──▶ IN_QC
   │                                                                                 ├─approve─▶ APPROVED ─▶ CLOSED
   ├──decline (reason)──▶ CLARIFICATION_REQUESTED ──clarify──▶ ASSIGNED              └─return──▶ REVISION_REQUIRED ─▶ IN_PROGRESS
   └──ask clarification──▶ CLARIFICATION_REQUESTED
any open state ──reassign──▶ REASSIGNED (the new holder sees, then accepts, anew)
```

Stages shown to a reader: not assigned, assigned, delivered (reached them, not seen), seen not accepted,
waiting for clarification, accepted, in progress, blocked, handed in, under review, needs revision,
approved, completed, cancelled.

## 9. Financial numbering

Unchanged (ADR-145).

## 10. Reporting architecture

- One function, `metricsOf` in `src/tasks/accountability.ts`, computes stage, acceptance, waiting, work, review,
  completion and delay from `task_events`.
- The monitor, case report sections 13–14, the accountability PDF and workbook, and the per-person performance
  table all read it, so they cannot disagree.
- PDFs and workbooks are written in the requester's language through one document locale (`withLocale`).

## 11. Notification architecture

- **Event notices:** accepted, submitted, returned, done. Each goes to the project's account owner or the
  holder, by rule.
- **Timed notices:** not seen, not accepted, not started, deadline near, overdue.
  - Counted in working hours on the organisation's calendar, sent only inside working hours.
  - Repeated up to a limit, then escalated to the account owner, the creator or the unit manager.
  - Nobody is asked to chase themselves.
- **No duplicates:** each notice is claimed in `task_notices_sent` before it is sent. A late run sends only the
  latest step.
- **Out of the app:** mail, push and messenger text is translated to the recipient's `users.locale` as it
  leaves. What is stored stays Persian.
- **Locally:** push subscriptions, webhooks and the messenger state are cleared, so nobody is messaged from
  the Mac.

## 12. Testing results

| Suite | Result |
|---|---|
| API (`apps/api`, vitest) | 1,048 passed, 0 failed |
| Web (`apps/web`, vitest) | 523 passed, 0 failed |
| Type checks (contracts, API, web) | clean |

New tests:
- API: `109-system-updates`, `110-task-accountability`, French completeness and answers (`029`), mail in the
  reader's language (`006`), the web image's guides (`077`).
- Web: `system-notice`, `task-accountability`, `french`, `carry`, `project-updates`.

Two tests that depended on today's date (`095-metro`, web `home`) were made date-independent.

Screen sweep in French, as the administrator and a designer, on desktop and phone: 112 screens, no exception
and no server error.
- The «untranslated» findings are names people typed: clients, projects, people.
- Also left Persian on purpose: the two companies' own invoice forms (ADR-125), the language names in the
  language menu, and the example questions of «پرسش از داده‌ها», which are read in Persian.
- The phone page's form titles were found untranslated and were fixed.

PDF tests ran with the Mac's Brave browser: Playwright's browser cache is no longer on this Mac.

## 13. Security validation results

- `task_events` cannot be changed, deleted or truncated, whoever asks (tested).
- New routes need a session (401 without one, checked on the server), their permission, and the reader's reach.
- The tenant and read sweeps (`039`, `057`) were reviewed for every new query.
- The first view is recorded only for the task's holder or co-assignee, and only from the task page.
- HawkScan was not run: `HAWK_API_KEY` is not set.

## 14. Performance observations

- The monitor reads at most 20,000 open tasks per organisation.
- Events are read in batches of 1,000 tasks, through the index `(taskId, seq)`.
- The reminder round runs over the open tasks of each active organisation.
- On the server's data (4 tasks, 13 events) every page answers at once. The account monitor's 20,000-task
  measurement (ADR-149) bounds the same reads.

## 15. Deployment procedure

1. **Before.** On 192.168.11.2:
   - admin fingerprint 11f8420c7530;
   - 86 people, 29 projects, 4 tasks, 6,001 audit rows, 206 files;
   - 87 migrations.
2. **Code.** `git bundle` of 25451b4..main, then fetch and fast-forward on the server.
3. **First upgrade.** `infrastructure/hivamis upgrade` took a backup (`hiva-db-20261219-054726.dump`, files tar).
   The web image failed to build: the French guide was not copied into it. Nothing was restarted; 25451b4
   kept serving.
4. **Fix.** a3ccd6f, with a test. Upgrade again with `--no-backup`, as the 05:47 backup was minutes old and
   the server was not yet in use.
5. **After.**
   - API ready, version a3ccd6f;
   - 89 migrations, latest `20261216100000_task_accountability`;
   - release 2026.12.16 recorded SUCCEEDED at 06:01 UTC;
   - all four containers healthy, no errors in the API log;
   - the same counts, and admin fingerprint unchanged;
   - 13 task events carried in; append-only triggers present;
   - the backup reads back: 196 tables of data, 208 files.

## 16. Backup and rollback instructions

Backup: `~/CRM_H/backups/hiva-db-20261219-054726.dump` and `hiva-storage-20261219-054726.tar.gz` on the server.

To go back to 25451b4:
```bash
cd ~/CRM_H && git checkout 25451b4 && infrastructure/hivamis restore --db backups/hiva-db-20261219-054726.dump --storage backups/hiva-storage-20261219-054726.tar.gz --yes && infrastructure/hivamis upgrade --no-backup
```

The migrations only add tables, so the old code also runs on the new database without a restore. A restore
loses anything written since 05:47 on 2026-12-19.

## 17. Remaining issues

- **The window's history.** The release history shown comes from the server's `system_upgrades`, carried
  over with the data from the old server on 2026-12-15. The dates are those of the old server's own
  deployments.
- **Tasks before 2026-12-19.** No view was recorded before today. For them the system says «unknown», not
  «not seen».
- **Client documents.** The approval certificate stays in the language it was issued in. The weekly mail to a
  client is Persian: a client has no language on record.
- **Not yet tried with an account.** The assistant (qwen3:8b) on the new server answered directly (27 s) but
  has not been tried through the app. The owner's sign-in is needed for that, and for seeing the window.
- **Waiting on the owner:**
  - switch-over date (final data copy from the old server, then `PUSH_DELIVERY` on);
  - router reservation of 192.168.11.2;
  - a new server password;
  - `HAWK_API_KEY`.
