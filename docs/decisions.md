# Architecture Decision Records

Each record states the decision, what was actually considered, and what it costs.

---

## ADR-001 — Modular monolith, not microservices

**Context.** The master brief explicitly required evaluating monolith, microservices,
event-driven, serverless and hybrid rather than assuming one.

**Decision.** A modular monolith with enforced internal boundaries.

**Alternatives considered.**

| Option | Verdict |
|---|---|
| Microservices | Rejected. Hiva's core operations are transactional across module boundaries — a QC rejection atomically touches reviews, revisions, deliverable state, two SLA clocks and audit. Splitting them turns one transaction into a distributed saga for an organisation of ~15–200 users. |
| Serverless | Rejected. Background SLA ticking, long-lived database connections and stateful workflow transactions fit poorly; cold starts hurt an internal tool used continuously through the working day. |
| Event-driven | Partially adopted. Transition effects and notifications behave like domain events, but synchronously and inside the transaction, which is what the consistency requirement demands. |
| Modular monolith | **Chosen.** |

**Consequences.** One deployable unit; simple local development; strong consistency for free.
Discipline must come from code review rather than network boundaries — mitigated by the
single-write-path rule for `state` and by `packages/contracts` as a shared source of truth.

---

## ADR-002 — A declarative workflow engine as the single write path for state

**Context.** Doc_H's value is in its control points. If any code path can set
`project.state = 'ACTIVE'`, every rule becomes advisory.

**Decision.** All 13 entity lifecycles are declared as data in `packages/contracts/src/workflows.ts`.
`workflow/engine.ts` is the only code that writes `state`, and the CRUD factory strips `state`
from every PATCH body.

Precisely, there are two sanctioned entry points and no others:

- **`transition()` / `transitionWithin()`** for a move the actor initiates. Both run the same
  body — permission, mandatory reason, Doc_H guards, effects, `StateTransition`, audit, SLA.
  The second exists because Prisma has no nested interactive transactions and some moves must be
  atomic with other writes: converting a lead also creates a Company and an Opportunity, and a
  failed QC review raises a revision alongside the deliverable's move. Those callers join the
  engine's transaction rather than opening their own around it.
- **`cascadeState()`** for a move on a *second* entity caused by the first — approving a brief
  moves its opportunity to `BRIEF_COMPLETED`. Guards and permissions are deliberately skipped:
  the causing transition was already authorised and already passed its guards, and re-checking
  would demand the actor hold permissions on an entity they are not acting on. Traceability is
  not skipped — the `StateTransition` row and the audit event are written, which is exactly what
  the inline `tx.<model>.update({ state })` calls this replaced were omitting.

Three code paths previously wrote `state` directly. Converting a lead skipped the declared
`QUALIFIED → CONVERTED` precondition entirely, so a brand-new lead could be converted. A failed
QC forced a deliverable to `REVISION_REQUIRED` from any state and left no row in its history. And
the brief cascades moved their opportunity silently, leaving gaps in that opportunity's own
timeline. All three now go through the entry points above.

Since ADR-016, the vocabulary is also a database constraint, so a direct `UPDATE` or a data
import cannot introduce an undeclared state either.

**Alternatives considered.** Temporal and Camunda were considered and rejected: both are excellent
for long-running distributed orchestration, but they would add an external service and a second
programming model to enforce rules that are fundamentally *database constraints with permissions*.
A hand-rolled engine here is a few hundred lines and keeps everything in one transaction.

**Consequences.** Illegal transitions are impossible rather than discouraged. A test asserts that
a direct `PATCH { state: 'CLOSED' }` is silently ignored. The cost is that every new lifecycle
must be declared before it can be used — which is the intent.

---

## ADR-003 — Doc_H rules as named guards, not scattered conditionals

**Context.** Rules like "an out-of-scope change may not reach the customer before all six impact
dimensions are assessed" cannot be expressed by RBAC.

**Decision.** A guard registry. Each guard is a named predicate that returns a Persian message
*and the Doc_H clause it enforces*. Transitions declare which guards apply.

**Consequences.** The API returns HTTP 422 with `details.rule = "Doc_H §8 — کنترل تغییرات"`, so
the UI tells the operator exactly which rule blocked them. Guards are unit-testable in isolation
and the mapping from document to code is legible to a non-programmer.

---

## ADR-004 — A form engine, not 130 hand-built screens

**Context.** Doc_H catalogues 130 forms and demands each behave as a Data Object with a sender,
receiver, approver, SLA and next process.

**Decision.** Forms are rows in `form_definitions` carrying a JSON field schema. One renderer, one
validator, one routing/approval/SLA engine serves all 130. 73 forms additionally carry a
typed `binding` that drives a first-class domain record.

**Alternatives considered.** Hand-coding each form was rejected as unmaintainable and as a
guarantee that the catalogue would drift from the documents.

**Consequences.** Adding or amending a form is a data change. The trade-off is that a generic
renderer cannot express a highly bespoke layout — acceptable, because these are structured
operational forms. Forms without a binding are honest structured communications, which is what
Doc_H asks of them; they are not presented as more than that.

**Versioned since roadmap #16.** "Adding a form is a data change" was true; *changing* one was
a data change that rewrote history, because every submission and every archived PDF rendered
under the schema as it stood today. Each schema change is now a `form_definition_versions` row,
a submission pins `definitionVersion` when it is filled in, and every reader — the submission
endpoint, the PDF, attachment discovery — asks for that version. The definition's `schema` column
remains the current version for new submissions. Schemas are compared structurally, not as
strings: JSONB reorders keys, and a string comparison minted a version on every seed.

---

## ADR-005 — Business-hours SLA arithmetic

**Context.** Doc_H states SLAs in *working* hours. A 4-working-hour SLA started at 16:00 on a
Wednesday is due Saturday at 12:00, not Wednesday at 20:00.

**Decision.** A calendar-aware arithmetic module driven by the organisation's own working days,
hours, break and holidays.

**Break model.** `Organization` stores `breakHours` as a duration, not a window, so the break has
no wall-clock position. It is modelled at the END of the working span: with 09:00–18:00 and one
break hour, productive time is 09:00–17:00. Any fixed position yields the same total per day;
placing it at the end keeps `addBusinessHours` and `businessHoursBetween` exact inverses and needs
no schema change. A budget that exactly consumes the rest of a day rolls to the next working
morning rather than landing on the closing instant, so a due date is always a moment the office is
open.

**Consequences.** SLA compliance figures are defensible. The calendar is data, so a change in
working hours needs no code change.

**Corrected after review.** Neither `addBusinessHours` nor `businessHoursBetween` subtracted the
break: both measured the full nine-hour span, so a "1 working day" (8h) SLA started at 09:00 came
due at 17:00 the *same* day, and the error compounded across multi-day policies. The
Wednesday-16:00 example above previously read "Saturday 11:00", which was that bug written into
the ADR. Separately, the AT_RISK threshold compared wall-clock durations, so a clock opened before
the Thursday–Friday weekend was flagged as nearly-due during the weekend having consumed no
working time; it now compares working hours consumed against the policy's budget. Two catalogue
entries were also wrong: `SLA_MEETING_MINUTES` read «۲۴ ساعت» as 24 *working* hours (three working
days, nearly a calendar week) instead of one working day, and `SLA_PROPOSAL_HANDOVER` carries
«همان روز» as a one-day approximation because "by close of business today" is not a fixed duration
the engine can express. Covered by the calendar tests in `004-engines.test.ts`, including the
weekend, a declared holiday, and a round-trip across a range of durations.

**Scopes (roadmap #13).** The calendar is resolved for a scope — organisation → department →
person — with a narrower scope's set fields winning and null fields inheriting. A person's
leaves are added to their holidays, so they have no working hours on those days. Every SLA
computation now uses the clock owner's calendar: the due date at start, the pause credit, and
the tick's consumption — a deadline is measured in the hours of whoever has to meet it. A unit
that works Thursdays gets Thursday deadlines; someone on leave has a clock that does not run.
The cache is keyed by scope, not by organisation.

**Pauses (roadmap #9).** A clock can be paused while its owner waits on someone else. The
implementation keeps the rest of the engine oblivious: on resume, `dueAt` is pushed out by
exactly the working hours paused, so `now > dueAt` still means breached, and the warning ratio
subtracts `pausedHours` from the hours elapsed. The alternative — leaving `dueAt` fixed and
teaching every reader to recompute — would have put the pause arithmetic in four places instead
of one. `pausedSeconds` (wall-clock, for people) and `pausedHours` (working hours, for the
arithmetic) are both kept because they answer different questions. Each pause is a row with a
kind, a reason and names, so "why was this late" has an answer rather than a number.

---

## ADR-006 — PostgreSQL as the only datastore

**Decision.** One database for relational data, JSONB form payloads, full-text search and the
job queue (via pg-boss).

**Alternatives considered.** Redis + BullMQ for jobs and Elasticsearch for search were both
rejected: the job volume is a handful of scheduled ticks and the search corpus is thousands of
rows. Each would add an operational component, a failure mode and a backup target for no
measurable gain.

**Consequences.** One thing to back up, monitor and restore. If search volume grows past what
`ILIKE` with indexes handles, the search route is a single seam to replace.

---

## ADR-007 — AI as an audited advisory layer with a deterministic core

**Context.** The brief demanded AI that respects permissions and never acts beyond its identity.

**Decision.** Capabilities declare the data permission they require and are checked before any
data is read. Every capability computes rule-derived findings from the database first; the
language model is additive narrative over that same grounded data. Every call is written to
`ai_interactions`. The AI layer has no write path to business data.

**Consequences.** The feature is useful with no API key configured — a genuine advantage, since
the deterministic findings (rule violations, incomplete briefs, unassessed changes) are the
highest-value output and are never hallucinated. Cost and vendor dependency are optional rather
than structural.

---

## ADR-008 — Single-organisation now, multi-tenant-ready by construction

**Decision.** `organizationId` on every scoped table and applied by the data layer to every
lookup — list, detail, update, delete, workflow transition, PDF export and AI grounding — but no
tenant provisioning, per-tenant branding or resolution middleware.

**Rationale.** Doc_H describes one organisation. Building SaaS multi-tenancy now would be
speculative complexity. Carrying the column costs nothing and avoids the migration that would
otherwise be required.

**What was actually true until recently.** Only *list* queries were scoped. Detail, update and
delete looked records up by id alone, as did the workflow engine, the admin user routes and the
AI and PDF layers — so with a second organisation present, a known id would have crossed the
boundary. The SLA calendar cache was a single process-wide slot, so a second organisation would
have inherited the first one's working week and holidays for up to a minute, silently
miscomputing every due date. Both are fixed; a cross-tenant suite in `003-security.test.ts` seeds
a second organisation and asserts its records are unreachable.

Cross-tenant reads return **404, never 403** — a 403 confirms the id exists, which is itself what
tenancy withholds.

**Still not in place**, and required before this could be sold as SaaS: tenant resolution from
the request (there is no subdomain or header mapping — `organizationId` comes from the actor's
own token), provisioning, per-tenant branding, and per-tenant form and workflow overrides.
`FormDefinition.code` and `SlaPolicy.code` are also globally unique rather than unique per
organisation, which a second tenant with its own form catalogue would collide on.

**Update (roadmap #50, ADR-064).** All of the above is now in place: resolution by host, provisioning,
codes unique per organisation, and the organisation's name on its sign-in page. Per-tenant form and
workflow overrides were already there through the form designer (#15) and the organisation's own
rules (#47).

---

## ADR-009 — Persian-first, RTL-first, Jalali dates

**Decision.** The interface is Persian and right-to-left by default; all dates render in the Solar
Hijri calendar; numbers render in Persian digits; Latin identifiers (codes, emails) are isolated
LTR inside RTL text.

**Rationale.** The organisation works in Persian and in the Jalali calendar. An
English-first UI with a translation layer would be a worse fit and a constant source of
mixed-direction bugs. Field labels carry both `labelFa` and `labelEn`, so an English locale is
additive rather than a rewrite.

---

**Entry, added after review.** Display honoured this from the start (`fa-IR-u-ca-persian` in both
`apps/web/src/lib/format.ts` and the PDF layer), but the form engine rendered a native
`<input type="date">`, which is Gregorian in practice — so a user read «مهلت: ۱۴۰۵/۰۶/۳۱» and had
to type `2026-09-22`. These are the fields filled every day, and they feed the SLA engine.

`JalaliDateInput` replaces both entry points. Typing works on its own — Persian, Arabic-Indic or
Latin digits, with `/`, `-` or `.` between them — and the calendar is an accelerator rather than
the only way in, so the control stays usable from the keyboard.

The wire format is deliberately unchanged: a `date` field still posts `YYYY-MM-DD`, exactly what
the native input produced for the same real-world day, so no Zod schema moved. A `datetime` now
posts a UTC instant, which is a correction rather than a change of contract — the old
`datetime-local` value carried no offset and was re-read in whatever timezone the server happened
to run in.

**Dependency.** `date-fns-jalali` (MIT), about 40 kB gzipped in the built bundle. Hand-rolling
against `Intl.DateTimeFormat` handles formatting but not the reverse direction, and Jalali month
lengths — اسفند is 29 or 30 days depending on the leap year — are exactly where hand-rolled
conversions break. Thirteen tests cover both directions, including a round-trip over every day of
a Jalali year, leap and common اسفند, and an early-morning time that crosses back into the
previous UTC day from Tehran.

**Language switch, added after review.** Every enum, role, department, module, form and field in
`packages/contracts` already carried both sides — 327 label pairs — but nothing in the UI could
reach the English one. `LocaleProvider` switches which side is read and flips `dir` and `lang` on
`<html>`; the choice persists to `User.locale`, which was already a column, through a new
`PATCH /auth/me/locale`.

Scope is deliberately partial and should not be mistaken for an English product. Switching today
gives English form names and field labels — the form engine is the surface with full bilingual
coverage, and it is the one people spend the day in. What stays Persian:

- **706 strings written directly into page components**, across 18 files. The largest are
  `Operations.tsx` (132), `Projects.tsx` (89), `Crm.tsx` (72), `Sales.tsx` (65) and `Forms.tsx`
  (62). Extracting them is the follow-up this pass deliberately did not start.
- **`STATE_LABELS`**, which carries `fa` only. Adding `en` to all 118 entries is translation
  work, not plumbing, and belongs with the extraction above.

The direction flip is applied before React mounts, so the layout does not visibly reverse on load.
## ADR-010 — Access token in memory, refresh token in storage

**Decision.** The access token lives only in a module-scoped variable; the refresh token is the
only value in `localStorage`, and it rotates single-use on every refresh.

**Rationale.** An XSS cannot read a token that is not in storage. The refresh token in storage is
the residual risk, bounded by rotation and server-side revocation. The alternative —
`httpOnly` cookies — is stronger against XSS but requires CSRF defences and complicates the
split-origin development setup; rotation plus a short access-token lifetime is the better
trade-off here.

---

## ADR-014 — تولید PDF با موتور مرورگر به‌جای کتابخانه‌ی PDF

**وضعیت:** پذیرفته‌شده

**زمینه**
سازمان سندمحور است: ۱۳۰ فرم، قرارداد، پروپوزال، فاکتور و گزارش پایان پروژه باید به شکل نسخه‌ی
رسمی قابل چاپ و بایگانی درآیند. تمام محتوا فارسی است.

**مسئله**
فارسی به شکل‌دهی وابسته به موقعیت حرف و چیدمان دوجهته نیاز دارد. کتابخانه‌های رایج تولید PDF در
جاوااسکریپت (pdfkit، pdfmake، jsPDF) این را انجام نمی‌دهند و خروجی آن‌ها حروف جدا و وارونه است —
یعنی سندی که برای این سازمان بی‌ارزش است.

**گزینه‌های بررسی‌شده**
1. **pdfmake / pdf-lib با قلم فارسی جاسازی‌شده** — نیازمند پیاده‌سازی دستی shaping و bidi. پرریسک و
   در عمل ناقص. رد شد.
2. **@react-pdf/renderer** — پشتیبانی bidi ناقص. رد شد.
3. **چاپ سمت کلاینت با `window.print()`** — رندر فارسی درست است، اما نقطه‌ی اعمال دسترسی به
   مرورگر منتقل می‌شود، قابل حسابرسی نیست و امکان تولید خودکار/بایگانی ندارد. رد شد.
4. **رندر سمت سرور با موتور مرورگر (Chromium via Playwright)** — انتخاب شد.

**تصمیم**
اسناد در Chromium صفحه‌بندی و چاپ می‌شوند. قلم Vazirmatn داخل سند جاسازی می‌شود تا خروجی مستقل از
قلم‌های نصب‌شده روی میزبان یکسان باشد.

**پیامدها**
- وابستگی به یک باینری Chromium (~۳۵۰ مگابایت) در محیط اجرا. مسیر آن قابل پیکربندی است و در
  نبودش سامانه با `503` تنزل شرافتمندانه می‌کند، نه خطای عمومی.
- رندر با شبکه‌ی غیرفعال و جاوااسکریپت خاموش انجام می‌شود؛ این هم‌زمان سطح حمله‌ی SSRF را می‌بندد.
- کیفیت خروجی برابر با چاپ مرورگر است: RTL، تقویم جلالی، ارقام فارسی و جدول‌های چندصفحه‌ای درست.

**مرتبط:** `docs/pdf-export.md`

---

## ADR-016 — The state vocabulary is a database constraint, not only an engine rule

**Decision.** Every table with a `state` column carries a CHECK constraint listing exactly the
states its workflow declares. The constraints are generated from the same contracts the engine
reads, by `prisma/generate-state-constraints.mts`, so the two cannot drift.

**Rationale.** ADR-003 makes `workflow/engine.ts` the only sanctioned writer of `state`, but
"sanctioned" is a property of the application: a direct `UPDATE` in a console, a data import, a
restored dump or a future code path that has not read this document can all still write nonsense.
A CHECK constraint makes the vocabulary a property of the schema, which those paths cannot route
around. It does not replace the engine — the engine enforces *which transition* is legal, and
under whose permission; the constraint only enforces *which states exist*.

**Consequences.** Adding a state means a migration, not just a contracts edit — which is the
intended friction. The constraints are regenerated rather than hand-edited; the generator is the
source of truth and the migration is its output.

---

## ADR-017 — One database schema per test file

**Decision.** Each API test file runs against its own PostgreSQL schema, cloned from a template
that is migrated and seeded once per run. Files run in parallel. `HIVA_TEST_ISOLATION=shared`
restores the previous behaviour — one schema, sequential, nothing dropped.

**Rationale.** The suite used to drive one shared schema through every file and never reset it,
so a test could pass because of a row an earlier file, or an earlier *run*, had left behind. That
was not theoretical: one security test selected project `PRJ-000016`, a code that existed only
because repeated runs had pushed the counter that far, and the PDF export file depended on
records that only the lifecycle file ever creates. Both had been green for months. Neither
survived contact with a clean database.

A schema rather than a database because `CREATE SCHEMA` needs no CREATEDB privilege, takes no
lock a parallel worker might contend on, and keeps every artefact inside the database named by
`DATABASE_URL`, so CI provisions nothing extra.

Cloning rather than migrating-and-seeding each file because the seed is the expensive half:
0.23s against 1.25s measured. The clone replays migration SQL and copies the seeded rows in
foreign-key order, which is also why it does *not* use `prisma migrate diff --from-empty` —
that round-trips through Prisma's schema model, which has no concept of a CHECK constraint, and
would silently drop all 15 of the ADR-016 constraints.

Every schema is built in the global setup, before the first worker starts — not lazily in each
file's own setup, which was the first version. Lazy provisioning meant one worker replaying 313
DDL statements while others were mid-test; the catalogue locks that takes were enough to push
their queries past Prisma's 5-second connect timeout, and the suite failed about one run in four
with an HTTP 500 that looked like an application bug. With all DDL finished before any test
runs, thirteen consecutive runs passed. The clones are built a few at a time, which is safe only
there: nothing is waiting on the database yet.

**Consequences.** The suite is repeatable: two consecutive runs from an empty database produce
identical results, and any single file passes on its own. Wall-clock fell from 23.3s sequential
to 16.2s parallel on the same tests. Tests may no longer read data another file created — which
is the point, and cost two fixes to get to. `tests/007-isolation.test.ts` asserts the mechanism
is actually in effect, because a silent failure here looks exactly like success.

---

## ADR-018 — Delegation is a record, not a shared password

**Decision.** Authority can be lent for a bounded time through a `Delegation` row: who, to whom,
which permissions and roles, from when to when, why. The delegate's token carries the lent grants
with an attribution map (`delegated`, `delegatedRoles`), and everything done on a lent grant is
recorded with `onBehalfOfId` — on the state transition, on its audit row, on a form decision — and
every gated request that passed only because of a delegation writes a `DELEGATION_USED` row
naming the lender and the URL.

**Rationale.** The model names one approver per step. When that person is away the chain stops,
and in practice organisations route around it by sharing a password, which turns every audit row
in the system into a guess about who was at the keyboard. The alternative had to be easier than
the workaround: a person lends exactly what they hold, for a few days, with a reason, from a page
— and gets it back with a click.

**Constraints that make it safe.** Only what the delegator holds *right now* is granted, re-checked
every time a token is issued, so a delegation cannot outlive a demotion. Nothing is lent that the
delegate already has, so the attribution map names only what came from someone else. Ninety days
is the ceiling — a longer absence is a role change. Revocation ends the delegate's sessions, so
the lent grant lives at most until their current access token expires, the same window a role
change has (ADR-010).

**Consequences.** A delegation shows in the audit trail from three angles — granted, used,
revoked — and the record history says "A, as B's delegate". Any request gated by
`requirePermissions` is covered automatically; the workflow engine and the form engine attribute
their own rows because they check permissions themselves.

---

## ADR-019 — An exception must be possible, and expensive, visible and temporary

**Decision.** The CEO or deputy (`governance.waive`) can grant a `Waiver`: one guard, one record,
optionally one transition, a reason of at least ten characters, an expiry of at most thirty days.
Enforcement treats a failing guard covered by a live waiver as holding, spends the waiver in the
same transaction, and writes what was waived into the transition's audit row. Preflight shows a
waived check as satisfied and says by whom. The register is visible on the executive dashboard and
in the data-quality report, beside the rules set aside by accident.

**Rationale.** A blocked guard was a dead end, and a dead end moves the work outside the system —
losing both the rule and the trace. In practice the CEO does sometimes need to say "start without
the contract this once; on my authority". If the system cannot express that, the organisation
expresses it in a chat message and the project starts anyway, with no record and no rule. The
design goal is not to make exceptions easy; it is to make the *recorded* exception easier than
the unrecorded one.

**What keeps it an exception.** Single use — the first transition it lets through spends it.
Bounded — thirty days at most; a permanent exception is a rule change, and belongs in the
contracts. Narrow — one guard on one record, never a class of records. Named — the reason is
mandatory and stays in the register with the grantor's name. Counted — `waiversOpen` and
`waiversUsed30d` on the dashboard, so drift toward routine exceptions is visible as a number.

**Alternatives rejected.** A "force" flag on the transition endpoint: no reason, no expiry, no
register, and it would have to be guarded by the same permission anyway. Editing the record to
satisfy the guard: that is the workaround this replaces, with a lie in the data instead of a
truth in the register.

---

## ADR-020 — Rules are versioned by fingerprint, and every transition names its version

**Decision.** At boot the API fingerprints each rule set the code declares — the state machines
(`WORKFLOWS`), the role grants (`ROLE_PERMISSIONS`), the SLA catalogue (`SLA_POLICIES`) — and,
when a fingerprint is new, stores the full snapshot as the next version, effective from then.
Every state transition records the workflow and permission versions in force when it happened,
on the row and in its audit event. `/rules/at`, `/rules/diff` and `/rules/for-transition` answer
the auditor's three questions: what was in force then, what changed, and what allowed this.

**Rationale.** The rules are data (ADR-003, ADR-004), which is the platform's advantage — and
until now its blind spot: a change to a guard or a grant rewrote history, because nothing said
which rules a past decision had been judged by. Any organisation under review eventually hears
"was this decision right under the rules of that time". The answer had to be on the row.

**Why fingerprints rather than a version number in the code.** A number someone has to remember
to bump is a number that will not be bumped. A fingerprint is bumped by the change itself, and
the same content always maps to the same version — a rollback of the code registers nothing and
resumes stamping the old version. Key order is canonicalised first, so a cosmetic reordering is
not a new version.

**Consequences.** A rule change is visible in the Admin tab within one boot, with a diff in words.
The Rule Lab (roadmap #5) can replay history under a chosen version because the snapshots are
complete. The `note` on a version is optional today; the seed and the boot leave it empty, and a
future rule editor should fill it.

---

## ADR-021 — Policy changes are regression-tested against history before they are made

**Decision.** `/rules/lab` takes proposed edits to the rules — a transition's guards or required
permission, a role's grants — applies them to a copy of the running rule sets, and replays the
transition log under the copy. It reports the past moves the candidate would have refused and,
for a guard the candidate drops, the past blocked attempts it would have let through. Nothing is
written. The blocked attempts come from `TRANSITION_BLOCKED` audit rows, which the engine now
writes whenever a guard refuses a move, naming the guard.

**Rationale.** A rule change in an organisation is usually argued from anecdote — "Account QC
slows everything down" — and decided without evidence, then discovered to have consequences.
Because the rules are data (ADR-003) and the log is complete, the evidence is available: how many
of last quarter's approvals would have failed, how many attempts died on the rule being loosened.
That is the difference between changing a policy and guessing.

**What the lab states rather than hides.** Permissions are replayed against actors' *current*
roles, because roles at the time are not recorded. A guard the candidate adds is evaluated
against the record *as it stands today*. Cascaded transitions are not replayed. These three
assumptions are returned with every result, and the UI prints them under the numbers.

**Consequences.** `TRANSITION_BLOCKED` is also a friction log in its own right: where people push
against the rules, by guard, over time. The rule editor of the future (roadmap #47) should run the
lab before publishing — the shape is ready for that.

## ADR-022 — Capacity is advice, not a rule

**Decision.** `GET /tasks/suggest-assignee` ranks a unit's people by free capacity on their own
calendar (ADR-005 addendum, roadmap #13) and by how their finished tasks actually went, and
returns the ranking with its reasons and its warnings in Persian. Over-capacity is a warning
carried beside the name. It is not a guard, and nothing in the assignment path refuses a
transition on capacity grounds. The traffic board reads the same function, so the board and the
suggestion cannot disagree.

Capacity itself is the smaller of what a person's calendar holds in the window and what their
contract (`weeklyCapacityHours`) says, and commitment is what is *left* of their open tasks —
estimate minus hours already logged (roadmap #14) — or their allocations, whichever is larger,
which is the convention the traffic board has always used.

**Rationale.** Doc_H nowhere forbids overloading a person; a deadline sometimes costs a weekend,
and that is a manager's call to make with the number in front of them. A system that refuses the
assignment does not prevent the overload — it moves the work to a chat message, where nothing is
measured. Advice at the moment of decision changes behaviour; a 422 changes where the decision
is recorded.

**Consequence.** One thing *did* become a rule: `task.assign` now requires `payload.assigneeId`
(400 `ASSIGNEE_REQUIRED`). Dispatch starts the four-hour acceptance clock, and a clock with no
owner measures nobody — which was possible before and is not a judgement call.

## ADR-023 — A breach is predicted from comparable clocks, and the prediction shows its working

**Decision.** `predictClocks` answers, for every open SLA clock: of the finished clocks of the
same policy and the same unit that were *still open at the point this one has reached*, what
share went on to exceed the budget. That conditional share is the probability. It is raised —
never lowered — when the owner is over capacity, by at most half again at 200 % utilisation
(roadmap #12). Below eight comparable clocks the model falls back to the policy across all
units, and below eight of those it returns the consumption ratio and says `source: NONE`.

Every prediction returns `becauseFa[]`: the number of comparable clocks, the share that
breached, the median they took, and whether the fixed threshold is still silent. The owner is
told once per clock (`riskNotifiedAt`) when the probability passes 0.7.

**Rationale.** `warnAt` fires at a fixed fraction of the budget, which tells a person they *were*
late — three-quarters of the deadline is already spent by then. The clocks are a complete record
of how long each policy really takes in each unit, so the same question can be answered at the
start. A conditional share over real observations is defensible in a way a fitted curve is not:
a unit manager can check it by counting.

**Why the load adjustment only goes up.** A person with free capacity still has to do the work;
claiming a discount for it would be inventing evidence the clocks do not contain.

**Consequences.** `riskProbability` is kept beside `riskNotifiedAt`, so the predictions can be
scored against what happened — the honest way to find out whether the model earns its place.

## ADR-024 — Conditional approvers are data on the form, evaluated by one pure function

**Decision.** A form definition carries `routing`: rules of the shape *condition on the submitted
values → roles that must also approve*. `evaluateRouting` in `@hiva/contracts` is pure and total,
so the browser runs it on every keystroke while the form is filled, the server runs it at submit,
and `POST /forms/definitions/:code/routing/preview` runs it for any other client — all three
reach the same answer by construction. Doc_H's `approverRoles` are a floor the rules can only add
to. The result is stored on the submission (`requiredRoles`, plus the rules that fired), and the
decision endpoint authorises against *that*, not against whatever the definition says today.

Routing is versioned with the schema: a rule change mints a new definition version (ADR-004,
roadmap #16), because it changes who was entitled to approve.

**Rationale.** The field-condition pattern already existed for `visibleWhen`; lifting it to the
routing level covers "a discount above X needs the CEO", "a contract above Y goes through Legal"
and most of the customisation requests that would otherwise arrive as code. Storing the outcome
rather than recomputing it means a submission's approvers cannot be changed retroactively by an
administrator editing a threshold.

**Every rule carries a sentence.** `whenFa` is written by the person who made the rule and is
shown three times: while the form is filled, in the approver's notification, and beside the
decision afterwards. An approval request that cannot explain why it landed on someone's desk is
the thing this feature exists to replace.

**Thresholds are defaults, not Doc_H.** Doc_H fixes who approves each form but names no figures,
so the shipped rules are marked `DEFAULT` and the admin screen exists to change them. A rule
that does restate a clause is marked `DOC_H` and carries its `docRef`.

## ADR-025 — An approval is a chain of stages, and the executive bypass stops at a declared one

**Decision.** A form definition may declare `approvalChain`: ordered stages, each naming roles, a
quorum (default one) and optionally a condition on the submitted values. `buildStages` resolves
it against a submission — dropping stages whose condition does not hold, and appending one final
stage for any role that routing (ADR-024) added but no stage covers. The submission stores the
resolved stages, the index it has reached and `currentRoles`, the roles that may decide *now*.

An approval clears a stage only when that stage has the distinct approvals its quorum asks for;
the same person cannot count twice. A rejection or a return ends the chain wherever it stands.
The form's SLA clock runs until the form is decided, not until the first signature, and only the
waiting stage is notified.

A form with no declared chain resolves to a single stage over its required roles, quorum one —
bit for bit the behaviour every form had before chains existed.

**Rationale.** Doc_H has multi-step approvals in several places; the catalogue could only express
them as one `approverRoles` list, where whoever clicked first ended the form, or as two separate
forms, which is how the organisation had been working around it. Stages say the thing directly.

**The bypass stops at a declared stage.** SUPER_ADMIN, CEO and DEPUTY can approve any ordinary
form. A declared stage exists precisely because *that* person's sign-off is the point of it, so
the bypass does not apply there — otherwise a deputy could clear the unit manager's stage and
then their own, and the chain would be decoration. The bypass still applies to the implicit
single stage and to the routed-in stage, where it never meant anything more than convenience.

## ADR-026 — The designer writes the same FieldDef the catalogue declares, and the seed yields to it

**Decision.** `PUT /forms/definitions/:code/design` replaces a definition's field list with the
same `FieldDef` shape the Doc_H catalogue declares in TypeScript, validated by the same rules and
rendered by the same component. Editing marks the definition `customizedAt`, and
`publishDefinition` then refreshes only its metadata: the catalogue stops pushing its schema over
the organisation's. A form the organisation invents is `isCustom`, numbered from 1000, and the
seed never touches it at all.

**What cannot be edited.** The required fields of the shipped definition are protected: they may
not be removed, retyped or made optional. That set is derived from the catalogue rather than
listed by hand, so it covers Doc_H §C's nine order elements and the keys every typed binding
reads without a second source of truth to keep in step.

**Rationale.** ADR-004 already said adding a form is a data change, not a code change — but a
programmer still had to write TypeScript, so every new customer was a development project. This
is the half that was missing. Keeping one `FieldDef`, one validator and one renderer is what
makes it safe: a designed form is not a second-class form, and the preview cannot drift from the
real thing because it *is* the real thing.

**Why the seed yields rather than merges.** A merge would need a rule for every conflict —
renamed field, changed type, removed option — and would silently produce a schema nobody wrote.
Yielding is predictable and says so in the seed output; an organisation that wants the catalogue's
version back can clear the customisation deliberately.

## ADR-027 — The offline queue is the app's, not the service worker's, and it never lies about what happened

**Decision.** A form submitted with no connection is written to an outbox (IndexedDB, falling
back to localStorage and then memory) with a key the device generates, and sent by the app when
the network returns. The service worker caches only three things — the app shell, hashed build
assets, and GETs of form definitions — and never intercepts a submission. `clientKey` on
`form_submissions` is unique per organisation, so a retry over a link that dropped after the
server wrote the row returns the original submission rather than filing a second one.

Sync keeps three outcomes apart: **accepted** (marked sent, carrying the code the server gave
it), **refused** (a 4xx — the item stays in the queue with the server's Persian message, for a
person to fix or discard) and **unreached** (5xx or network — the item waits, attempts counted).

**Rationale.** Background Sync in a worker can retry, but it cannot explain. The roadmap named
the hard part exactly: a form filled offline may be refused by a guard on arrival, and the
person has to be told, in their own screen, with their own data still in front of them. Queueing
in the app is what makes that possible; it also means the queue is visible — a device carrying
three unsent forms says so in the header rather than looking like everything went through.

**Why a storage fallback rather than IndexedDB alone.** A phone in private mode, or a browser
with site data restricted, would otherwise silently lose a form somebody typed standing in a
warehouse. localStorage is smaller and less private, but a queued form that survives is the
point of the feature.

**No new dependencies.** The service worker is forty lines of cache rules written by hand rather
than a generated bundle: a form the production unit fills on set is not the place to discover
what a plugin's default strategy decided.

## ADR-028 — Semantic memory on stock PostgreSQL, with the embedder named on every answer

**Decision.** `memory_documents` holds one row per remembered record — brief, proposal, meeting
minutes, lesson learned, client feedback, status report — with the text worth keeping and its
embedding as a `double precision[]`. Retrieval is hybrid: the cosine of the query's vector
(computed in the API over a trigram-filtered shortlist) blended 65/35 with `pg_trgm` word
similarity. Both halves come back with every hit, and the search states which embedder produced
the vectors.

Embeddings come from `EMBEDDING_URL` — any OpenAI-shaped `/embeddings` endpoint, which includes
a local Ollama, LM Studio or vLLM — when one is configured, and from a deterministic local hash
embedder (feature hashing over words and bigrams, TF-weighted, L2-normalised) otherwise. A
service that fails falls back rather than failing the search.

**Why not pgvector.** The roadmap asked for it, and ADR-006's reasoning does allow it: it is a
PostgreSQL extension, not a new datastore. But requiring an extension means a deployment that
cannot install one has no feature at all, and an agency-sized corpus does not need approximate
search — a few thousand rows, filtered by trigram first, is milliseconds of dot products. Where
pgvector *is* installed, adding a `vector` column and an HNSW index is a drop-in optimisation
that changes none of the arithmetic above; `docs/operations.md` carries the migration.

**Why the embedder is named.** A hash embedder is not a language model: it cannot know that
«کمپین» and «campaign» are the same idea. Presenting its output as "semantic search" without
qualification would be a claim the system cannot support, so both scores are shown and the basis
is stated in words on every response and on the page.

**Permissions.** Memory is indexed once and read per caller: each kind declares the permission
its records carry, and a kind the caller cannot read is never searched. Memory can widen what
somebody *finds*, never what they may see.

## ADR-029 — A lesson is surfaced without being asked for, and answered rather than acknowledged

**Decision.** A project's overview retrieves past lessons against its own text (ADR-028),
excluding its own project, and raises the score for three plain signals: the same client
(+0.18), a shared execution unit (+0.10) and the same account owner (+0.05). Every hit returns
`whyFa[]` — which signals applied, and whether the textual match was semantic or lexical.

A lesson can be answered in exactly two ways: `APPLIED`, or `NOT_RELEVANT` with a written
reason. An answered lesson leaves the list and joins a count; the answer is written to the
project's history as `LESSON_REVIEWED`.

**Rationale.** Doc_H §15 makes lessons mandatory and the closing checklist asks for them, so the
organisation has been *writing* them for years. Reading them is the part that never happens,
because finding the relevant one means remembering it exists. Asking the question on the team's
behalf, at kick-off, is the whole feature.

**Why there is no "seen" button.** "Acknowledged" measures attention, not learning, and would
make the count meaningless within a quarter. Forcing a choice between *used it* and *set it
aside, for this reason* produces something a manager can actually read — and the reasons
accumulate into evidence about which lessons keep being written and never used.

**Why boosts rather than filters.** A same-client filter would hide the lesson from another
client that is exactly the trap this project is walking into. The signals move a lesson up the
list; they never decide what is on it.

## ADR-030 — Brief quality is scored by rules that quote what they object to, and checked against returns

**Decision.** `scoreBrief` scores six text fields and two structured ones. Each text field earns
40 % for being present, up to 30 % for substance (words against a per-field minimum) and up to
30 % for specificity (a measurable target and a timeframe in the objective, demographics and
geography in the audience, an itemised scope, counted deliverables, a measurable KPI in the
success criteria), and loses 10 % for every vague phrase it contains. Every deduction is a Persian
sentence naming the field, and a vague phrase is quoted. Digits are read in Persian as well as
Latin form. The score and band are stored on the brief.

Beside the score, the organisation's own history is reported: the mean score of briefs that
became won deals, and — the number that matters — the share of briefs in each band that were
returned to Sales. Below five samples a figure is withheld and the page says why.

**Rationale.** Doc_H names the incomplete brief as recurring cycle 1, and the returned briefs are
mostly not empty but vague; completeness gave «افزایش فروش» the same 100 as three precise
paragraphs. A rule-based score is used rather than a language model's judgement so that it is
reproducible, explainable and arguable: a salesperson can see exactly what to change, and a
manager can dispute a rule instead of a number. The AI assistant's `BRIEF_ANALYSIS` may *draft*
improvements; it does not score them.

**Why the return rate is shown.** A score that does not track returned briefs is decoration.
Publishing the per-band return rate next to every score is how the rules get tested — and how
the organisation finds out if a rule is wrong.

**Advisory, not a guard.** The completeness guard still decides whether a brief can be approved
(ADR-003). Blocking on a heuristic score would move the vague brief into an email rather than
improve it.

## ADR-031 — An estimate is judged against what comparable work actually cost, at the moment it is declared

**Decision.** `estimateFor` ranks a unit's finished work orders (SUBMITTED or COMPLETED) against
the one being costed — text similarity of title, scope, expected output and format, plus a boost
for the same output format and for a budget within half-to-double — and keeps up to twelve above
a similarity floor, falling back to the unit's whole history (and saying so) when fewer than
three qualify. For each comparable it reports the declared cost, the *actual* cost (hours logged
on its tasks at each person's hourly rate, plus declared external spend) and the working days
from acceptance to submission. A proposed figure is judged against the p25–p75 range of actual
cost, or of declared cost when no comparable has fully-priced hours.

An actual cost with any unpriced hours is reported as unknown rather than as the priced part:
too small a number would make every estimate look generous.

The check runs in the cost dialog as the figure is typed, and again when the declaration is
saved; a figure below p25 with at least three comparables notifies the unit's managers.

**Rationale.** A declaration becomes the price. Without the comparison, an optimistic number
passes through Pricing untested and the loss appears at closure, when nothing can be done. The
comparison is only useful before the price is locked, so that is where it lives.

**Why a unit sees only its own history.** Cost is the unit's to declare (Doc_H §12), and another
unit's costs are not theirs to read; roles that set or approve prices see every unit.

**Advisory.** Doc_H makes the unit responsible for its declaration. The assistant makes a
figure visible; it does not overrule it.

## ADR-032 — QC stage zero blocks only on certainties, reads inside archives, and never writes from a guard

**Decision.** At the unit's handover (`deliverable.submit`), the guard `deliverable.passesStageZero`
runs mechanical checks against the work order. FAIL findings — which alone block — are
objective: a format named in the order's *format field* is absent both as a file and inside every
readable ZIP; a file is zero bytes; a PNG/JPEG's pixels disagree with dimensions the order spelled
out. WARN findings never block: fewer items than the order counted, draft-like file names, words
resembling the project's out-of-scope list, empty entries inside an archive. Anything uncertain is
downgraded — a missing format when an archive could not be read is a WARN, not a FAIL. Every
result lists what was checked and what was not.

**Formats come from the format field only.** The expected-output text says what is being made
(«۳ پوستر»), not how it is delivered; posters routinely arrive as PDF. Reading it as a format
requirement failed a correct handover in testing. Counts and dimensions may come from either.

**Persian needs whole-word matching.** A substring match fails correct handovers: «ورد» (Word)
sits inside «مورد», «تصویر» inside «تصویربرداری». Matching is on whole words, Unicode-aware.

**Archives are read, not trusted blindly.** Source formats (PSD, AI, Figma, After Effects) are
outside the upload allow-list, so an "open file" can only arrive inside a ZIP. A check that could
not look inside one would demand something nobody can upload. The ZIP's central directory is read
with no library and no decompression; ZIP64 and damaged archives answer "could not read".

**Guards are pure.** Preflight (#2) runs guards on a read, and the rule lab (#5) replays them
against history, so a guard that wrote would change real records on every "why can't I?" and
every policy experiment. The result is stored by the `deliverable.submit` effect when the
handover happens, and by the explicit check endpoint; a refused handover survives in its
TRANSITION_BLOCKED audit event, reasons included. Waivable through the governed waiver (#7).

**Rationale.** A good share of what the Account desk sends back needs no judgement. Catching it
before a person spends time is the point; blocking on anything less than certain would teach
people to route around the check.

## ADR-033 — Audit anomalies compare a person with themselves, and only ever inform

**Decision.** `security:scan` reads the last 24 hours of `audit_events` every fifteen minutes and
raises six kinds of alert: exports and downloads out of hours, a download surge, exports from
projects the person has no tie to, a surge of refused permissions, failed logins from one address,
and a reused revoked session. Each count is compared with **the same person's** median day over
the previous 30 days: the absolute thresholds are floors, and a person whose ordinary day is heavy
raises their own bar. Alerts are stored once per kind, subject and window (`fingerprint`), so a
rescan updates the evidence instead of repeating the alert, and a review survives rescans.

**Rationale.** The trail was always complete and inspectable, and docs/operations.md told an
operator to watch it by hand, which in practice means reading it after the damage. A global
threshold alone would be wrong in both directions — a finance lead's month-end is not a designer's
midnight — so the person's own history is the reference.

**Why nothing acts automatically.** An alert is a suspicion about a colleague. A false positive
that locked an account would punish someone for the system's mistake, and the right response to a
true positive usually starts with a conversation. So alerts notify holders of `admin.audit` —
never the person concerned — and a dismissal requires a written reason, because "this was fine" is
the decision most worth being able to check later. Nobody reviews an alert about themselves.
(Session revocation on token reuse is done by the auth layer at the moment of reuse, not here.)

**Why out-of-scope access skips some roles.** Executives, PMO, finance and legal work across the
whole organisation; "outside their projects" does not describe them and would only generate noise
that teaches reviewers to dismiss.

**Limits, stated.** The detectors see what the trail records — exports, downloads, denials, logins.
Record *reads* are not audited, so browsing is invisible to them; and "downloads before a
resignation" can only be approximated by a surge against the person's own baseline.

## ADR-034 — Minutes are drafted by rule and confirmed by a person; audio is an adapter

**Decision.** A meeting's notes become a *draft* (`meetings/extract.ts`): lines are split into
decisions and actions by their markers and verbs, an owner is resolved against the organisation's
active users (full name, then a first or family name only when it is unique), and a due date is
read from the Persian phrases people actually use — Jalali dates, «۱۲ مهر», weekday names,
«ظرف N روز», «پایان هفته» — counted from the meeting's date, not today's. The draft writes
nothing. Only the confirmed minutes create tasks, in one transaction with the minutes themselves,
each sourced `MEETING_MINUTES` to the meeting code so Rule 6 ("no verbal task") holds for them.

**Rationale.** The damage in a meeting is the action nobody wrote down, and the second damage is
the one written down against the wrong person. So ambiguity is surfaced, never resolved by
guessing: two «آرش»s become a choice, a commitment with no owner and no date is listed as such,
and every action shows the line it came from. A rule-based extractor is predictable and
testable; an LLM could raise recall later behind the same draft shape, and the confirmation step
would stay.

**Audio.** Transcription is an adapter to any OpenAI-compatible speech endpoint
(`TRANSCRIPTION_URL`), tested against a local stub. It is off by default: meeting audio is some
of the most sensitive material an agency has, and where it goes is the operator's decision. The
audio is not stored; the transcript is kept as the minutes' source.

**Limits, stated.** The extractor reads Persian notes written a line per item; free-flowing prose
yields fewer actions and more "unresolved" lines. A deadline phrase it does not know is left in
the title for the person to see.

## ADR-035 — Questions are answered from a catalogue of defined metrics, not translated into queries

**Decision.** «پرسش از داده‌ها» maps a Persian question to a *plan* over a fixed catalogue of
sixteen metrics (`src/ask/catalog.ts`): each has a written definition, the date that places a
record in a window, the dimensions it can be split by, the filters it accepts and the permissions
its fields need. The plan is built by deterministic rules (`src/ask/parse.ts`, Jalali windows in
`src/ask/periods.ts`); a language model is consulted only when the rules find no metric, and only
to fill the same plan from the metric list — it never sees data, and every name it returns is
resolved again under the asker's reach. The answer states its understanding, its definition, its
records, and — the rule the whole design turns on — the words of the question it did not apply.

**Rationale.** The roadmap's own warning: a question answerer over raw tables produces answers
that look valid and are wrong. The two ways that happens are a definition invented on the spot
("margin" as whatever the query happened to compute) and a condition silently dropped ("for TV
campaigns" answered as if it were not there). The catalogue removes the first — where a dashboard
already shows the number, the definition is the dashboard's, and a test compares them; that test
found the units report counting undated tasks as late, now fixed. Reporting unused words removes
the second.

**Permissions at field level.** A metric declares every permission its fields need, not the
report it lives in: margin needs `finance.read` *and* `pricing.read`. Individual performance —
splitting or filtering by a colleague — needs `report.executive`; anyone may ask about
themselves. Cost history is per unit unless the asker sets or approves prices (as in #24). A
refused number is never computed, and the refusal is audited as `PERMISSION_DENIED`, so asking
for finance in a sentence is seen by the #26 detectors exactly like trying the finance page.

**What depends on #1 and #21.** Cycle time and the date an opportunity was won or lost come from
the state-transition log that process mining (#1) reads. Persian normalisation for matching
questions, names and synonyms is the memory index's (#21).

**Limits, stated.** Sixteen metrics, not every question: what cannot be mapped says so, and is
logged (`ai_interactions`, `NL_REPORT`, unsucceeded) as the list of what to add next. "Projects of
the media unit" means projects in which the unit received a work order, and a margin is the whole
project's, not the unit's share — the answer says so. The model fallback is an adapter: its
validation is tested with a stub planner; a live model call is not exercised here.

## ADR-036 — A foreign figure is converted once, at its own day's rate, and keeps it

**Decision.** The organisation's currency stays the base of every amount column, so every report
sums like with like and none of them changed. A figure written in another currency is converted
when it is recorded, at the latest rate on or before its own date (issue date, payment date, the
day a contract or cost is recorded), and stores its currency, the figure as written, the rate and
the rate's date beside the converted one. Rates are a dated history (`exchange_rates`), recorded by
holders of the new `finance.rates` permission; correcting a day's rate needs a reason and never
moves a figure already booked. A figure with no rate for its day, or only one older than
`FX_MAX_RATE_AGE_DAYS`, is refused with the currency and the day named.

**Rationale.** The roadmap's point for this market: with the rial moving daily, a six-month
contract's margin means nothing without the rate at the moment each figure was recorded. Storing
only the foreign figure and converting at "today's rate" on read would make every past report
change every day; storing only the converted figure would lose the contract's actual terms. Both,
frozen together, are what an accountant would book.

**Settlement in the invoice's currency.** A dollar invoice is settled when its dollars are, whatever
the rials came to. Its base `paidAmount` is the settled dollars at the invoice's own rate, so
"outstanding" and project settlement read zero for a paid invoice instead of flagging the exchange
difference as a dispute; the difference is reported as a realised exchange gain or loss. Open
dollar receivables, dollar contracts and dollar costs are revalued at the latest rate in
`/reports/fx`, beside what they were booked at — the answer to "is this project still profitable in
rials?". A receipt against a foreign invoice must state its currency: guessed wrong, it is off by
a factor of a million.

**Limits, stated.** Rates are entered or imported; no live rate feed is wired (the market has
several competing "rates of the day" and choosing one is the finance team's decision, not the
software's). Internal cost is always in base. Budgets and opportunity values remain base-only.

## ADR-037 — Revenue is recognised from the work, measured three ways, and closed months stay closed

**Decision.** A project earns its contract value in proportion to the work done, by the method it
chooses: milestone shares, effort (hours logged ÷ hours logged + estimate still to go), or cost
(labour at hourly cost plus payments out ÷ the larger of declared and incurred cost). A single
function computes a project's position at any instant from records already kept, so any month can
be read as it stood at its end. Recognised minus billed is work in progress (unbilled or deferred).
A finished month can be closed, in order and once: each project's figure is frozen in
`revenue_entries`, and anything recorded later with a date inside it lands in the next open month
as a catch-up.

**Rationale.** The roadmap's point: without recognition, the month a contract is signed or an
invoice goes out looks profitable and the months the work is done look like losses, so a monthly
profit report means nothing. The milestones, estimates, timesheets (#14) and cost declarations
needed to measure progress were already in the system. "Done ÷ (done + still to do)" rather than
"done ÷ planned" keeps an overrun from recognising more than the contract before the work ends —
the overrun lowers progress, which is the truthful reading.

**Why closed months do not move.** A reported month that changes after the fact is worse than a
late correction: people have acted on it. Freezing it and carrying the difference forward is how
every set of books treats a closed period, and the frozen row keeps the numbers it was computed
from, so the month can still be explained.

**Limits, stated.** Hours are costed at today's hourly cost (the person's, or their unit's), not
the cost when they were worked; hours with no cost are reported as unpriced, not guessed. A
contract's value at a past date subtracts later amendments by their effective date. An expected
loss (declared cost above the contract) is flagged, not provisioned. There is no reopening of a
closed month in the application.

## ADR-038 — Media is an agency's pass-through: the vendor's net is never revenue

**Decision.** Media bought for a client is a first-class record with its own state machine
(`mediaOrder`: booked, aired with proof, reconciled against the vendor's invoice). Each order
computes, from the vendor's quote and the deal, what the client pays, what the vendor is owed and
the difference — under `COMMISSION` the client pays the gross and the vendor deducts the agency
commission; under `MARKUP` the vendor is paid net and the client pays net plus the markup. The
client is billed on an intermediary invoice whose lines separate the pass-through from the
commission. In revenue recognition (#29) the agency earns the commission when the order runs; the
pass-through lines of invoices and payments to media vendors are left out of billed revenue and
project cost alike.

**Rationale.** The roadmap's point, and the market analysis's: media buying has its own financial
structure — pass-through cost, percentage commission, intermediary billing — and it is the one area
where the leading agency platform is genuinely ahead. Treated as ordinary revenue and cost, a
10-billion media buy on a 1-billion service contract makes the agency look eleven times its size
at a tenth of its margin. The agency acts as an agent for the media: only what it keeps is revenue.

**Why the controls.** Booking is confined to the media unit, Account and management by a guard,
because roles do not know units and every unit role holds `media.buy`. Delivery needs its proof,
because the commission is earned when the media runs and "it ran" is a claim. A vendor invoice
that differs from the booking by more than half a per cent cannot be reconciled without a written
reason: an unexplained difference is money nobody agreed to pay. The media report lists the four
places money gets lost — ran and unbilled, flight over without proof, awaiting the vendor, billed
differently.

**Limits, stated.** One currency per intermediary invoice. A vendor's invoice is compared in the
order's currency; the exchange difference between booking and paying a foreign vendor is not yet
in the exchange report (#28). A media order is booked at today's rate. Contract values are taken to
be the service fee; media is billed through media orders, not inside the contract value.

## ADR-039 — Keys act as their creator, narrowed; webhooks are thin events from the transition log

**Decision.** An API key is not a new kind of user. It acts with its creator's authority, narrowed
to the permissions it was given, recomputed on every request from the creator's own roles — so a
key can never exceed its creator, never carries a delegation, never holds the permissions that
would let it make more keys, users, roles or exceptions, and dies with its creator's account. Only
a SHA-256 of the key is stored. Every audit row written through a key names it, through a
request-scoped context rather than a change to every caller. Webhooks read `state_transitions`
forward from a per-subscription cursor — the transition log is already a transactional outbox —
and deliver thin, HMAC-signed events: which record, which move, when and why, never the record
itself, and only for entities the creator may read, re-checked at each event.

**Rationale.** The roadmap's point: the API was already clean, versioned and permission-checked;
what it lacked was a non-human identity, and without one every integration (#32, #33, #40) becomes
a special case. A separate service-account user would have to be excluded from every list of
people — assignee pickers, capacity, the people the question box resolves — and would hold
authority nobody answers for. Acting as its creator keeps accountability with a person and needs
no new kind of principal. Thin events cannot leak what a subscriber may not read: anything more is
fetched with a key, under that key's permissions.

**Why the address checks.** A webhook URL is an admin's input that the server will call. Refusing
loopback, private and link-local addresses — on save, and again inside DNS resolution at connection
time, so a name that later resolves inward is still refused — and following no redirects closes
the path to cloud metadata and internal services. On-premise installations can lift it knowingly.

**Limits, stated.** Delivery is at most about a minute behind (a minute-scheduled job). A key's rate
budget is per API process. Webhooks cover state transitions only — not creations or field edits.
The audit detectors attribute key activity to the creator (with the key named).

## ADR-040 — E-invoices are prepared and validated here; the live transport is an adapter

**Decision.** Reporting an invoice to سامانهٔ مؤدیان is a submission record: its subject (original,
correction, cancellation), a 22-character tax number, the tax number it replaces, and the payload —
header, lines, totals in whole rials, in the authority's field names — fixed when prepared. Every
reason the authority would refuse it that can be known in advance (the taxpayer profile, the
buyer's national ID and postal code, the kind and state of the invoice, line arithmetic against the
total, the date) is checked first and named in Persian. After acceptance only a correction or a
cancellation may follow, and the invoice's own cancellation is refused by a guard until the
authority has accepted its cancellation. Sending is a mode: off (queued), sandbox (an in-process
stand-in), live (the direct API).

**Rationale.** For an Iranian company this is a legal duty, not a feature, and the roadmap asks
for it directly. The part that decides whether an invoice is accepted — the numbers, the
identifiers, the arithmetic, the sequence of original, correction and cancellation — is ours to get
right and is tested here. The transport — a nonce, a token signed with the taxpayer's key, the
invoice signed (JWS, RS256, `sigT` critical, certificate attached) and encrypted for the authority's
key (JWE, RSA-OAEP-256 + A256GCM), then an inquiry by reference — needs keys only a registered
taxpayer has.

**Sources, and what is verified.** The tax number's layout and check digit follow the public SDKs
of the authority's API — `InvoiceHeader::setTaxID` in Jooyeshgar/moadian: memory id, days since
1970 in hex (5), serial in hex (10), and a Verhoeff digit over the memory id with letters as ASCII
codes, the day padded to 6 digits and the serial to 12. The Verhoeff implementation is checked
against the textbook vector; the envelopes are checked by round trip with generated keys; the
transport is checked against a stand-in authority. None of it has been exercised against the
authority itself: the roadmap marks the live half **Adapter**, and operations.md says to go live
through the authority's test environment first.

**Limits, stated.** Invoice type 1 (identified buyer) and the sales pattern only; the export pattern
with currency fields is not implemented — an invoice in another currency is reported in rials at
its booked rate (#28). Every line uses the profile's default service and unit codes unless it
carries its own. Settlement is reported as credit. Doc_H form A03 is unchanged; the buyer's postal
code is kept on the client record.


## ADR-041 — The ledger stays in the accounting package; Hiva writes its vouchers, in its own columns

**Decision.** Each invoice, cancellation after posting, receipt and payment becomes a balanced
double-entry voucher in whole rials, posted to the account codes of the organisation's own chart
and written as a CSV in the column order, headings and date format the organisation sets. A batch
takes everything not yet posted up to a date, is numbered, keeps its file byte for byte, and marks
every record it carried; a record is never posted twice, and an invoice cancelled after it was
posted is reversed in a later batch, dated the day it was cancelled. Nothing is posted while an
account it uses has no code; a client without a detail code is a warning, not a stop.

**Rationale.** General-ledger accounting is out of scope by decision (market-analysis.md): Iranian
agencies already keep their books in a local package, and the gap the roadmap names is re-typing.
The part that decides whether the books agree — which accounts, which side, pass-through apart from
revenue (#31), a foreign receivable cleared at its booked rate with the difference as exchange gain
or loss (#28), no double posting, reversals — is ours and is tested here. The part that differs by
package is the file's shape, so the shape is configuration, not code.

**Not verified, and not built.** No package's import format has been checked from this repository:
the layout is general enough for a voucher import (voucher number, date, account, detail, debit and
credit or a signed amount), and operations.md says to import the first batch into a test company.
No live connection to any package's API is built; an API key with `finance.read` (#46) lets an
integration pull batch files instead. The export does not post supplier bills as payables (a
payment out is expensed when paid), period-end work-in-progress adjustments (#29), or the matching
of an advance with the invoice that follows it — those remain the accountant's.

## ADR-042 — A client's approval is sealed evidence: the addressee, the moment, the address, the hash of what they saw

**Decision.** A client approves a delivered deliverable or a presented proposal on a page reached
by a link sent to one named contact. What they will be shown — the subject, its client-facing
content, each file's SHA-256 read from storage — is frozen and hashed when the request is made;
files are re-hashed each time they are served, and one that no longer matches is not served. Before
approving, the client must download every file; when the organisation's email is on, they must
also enter a one-time code sent to the addressee at that moment. The decision is sealed with the
typed name, time, IP, browser, the page's event log and the previous decision's hash in the
organisation — a hash chain — and a trigger refuses later changes to the sealed row. The client
is emailed a receipt carrying the hashes. The decision is then applied through the workflow
engine as the staff member who asked, with their current permissions.

**Rationale.** Disputes about approvals («این آن چیزی نیست که تأیید کردم») are claims about a
file and a moment. The document store already kept a SHA-256 per upload; what was missing was the
link between a decision and exactly those bytes, an identity for someone who has no account, and
a record the organisation cannot quietly edit. The code to the addressee's mailbox means a
forwarded link cannot be used to decide; the receipt in the client's hands, and the chain, mean a
rewritten record disagrees with something outside the organisation's control. Applying the
decision as the requester keeps the Doc_H rules in charge: a client's approval cannot move a
record further than the person who asked for it could.

**What this is not.** It is an electronic record with integrity evidence — not a secure electronic
signature backed by a certification authority's certificate, and not legal advice about how a
court will weigh it. With mail off, identity rests on the link alone, and the record says so; a
decision made from an address the organisation's staff also use is flagged, because a link handed
over by hand could have been used by the person who handed it over. Contract signature is
roadmap #36.

## ADR-043 — The client portal is a second identity, not a narrowed staff account

**Decision.** A client contact gets a portal account of their own: invited by Account, the
contact's email as the sign-in name, a password they set themselves from the invitation, and a
token signed with a key derived for the portal alone under its own issuer. The account carries no
roles and no permissions; every portal read is scoped to its company and filtered field by field
into what a client may see. Account decides who is in (`portal.manage`, kept off API keys because
it creates identities), which files are shown (off by default, one box per file), and answers the
conversation. The approvals of #35 are decided in the portal by their addressee, recorded as a
portal decision.

**Rationale.** Doc_H §7 makes the system the single source of truth, and today everything with the
client goes through email and messengers. The server-side rules the portal needs already existed —
delivery only after Account QC, the client's approve and revision transitions, the client version
of the weekly report — so what was missing was an identity for someone outside and a view built
for them. A staff account with a "client" role would have put the client one misconfigured
permission away from internal data; a separate identity with its own token cannot reach a staff
route at all, and a view assembled field by field cannot leak a field nobody chose to include.

**Limits.** No single sign-on or second factor for clients; sign-in is email and password with a
lockout. A client sees every authorised project of their company, not a chosen subset; the
conversation is per project, not per deliverable; files are shared one by one. Annotation on
deliverables is roadmap #38; e-signature of contracts is #36.

## ADR-044 — E-signature through a provider adapter; the contract is signed by the envelope completing

**Decision.** A contract awaiting signature is sent, as one of its own PDFs with its SHA-256 fixed,
to a provider: the client's contact signs first, the organisation's signatory second. Hiva follows
the envelope — a signed callback only prompts it to read the status back — and when every signer
has signed it keeps the signed PDF and signs the contract through the workflow engine as the
sender. While an envelope is out, the guard `contract.signatureNotInFlight` refuses a signature
recorded by hand, so there is one path to «signed» at a time. The provider is an adapter: an
in-process sandbox, and an HTTP provider behind a REST contract of ours.

**Rationale.** operations.md said plainly that signature was recorded, not executed: the moment of
signing happened outside, and SLA_CONTRACT_DRAFT stopped at internal approval with nothing
measured after. Keeping the sending, the order, the declines and the signed file inside the record
closes that. The part that makes a signature legally binding — a certificate from a licensed
certification authority, used on the signer's side — belongs to the provider; our REST contract
lets any provider be connected by a thin bridge without Hiva knowing its API.

**Not verified, and not built.** No real provider has been connected from this repository; the
roadmap marks the live half **Adapter**. Hiva stores the signed PDF and its hash and shows the
certificate details the provider reports, but does not validate the signature embedded in the PDF
(PAdES) itself. The sandbox's signatures are labelled as such on the page, in the certificate and on
the signed file's last page. Two signers, in a fixed order, per envelope.

## ADR-045 — Live updates are announced by the database and carry only that something moved

**Decision.** Triggers on `state_transitions` and `notifications` call `pg_notify` from the
transaction that writes the row; each API process listens on one connection and relays events to
the signed-in browsers over server-sent events. A transition event says which record moved and
between which states — not its content — and reaches only people in the organisation who may read
that kind of record; a notification event reaches its recipient. The page answers an event by
re-reading the queries on screen, at most every two seconds, through the ordinary endpoints; polling
remains as a slower fallback.

**Rationale.** The roadmap names the cost: a minute's delay on the QC queue, the traffic board and
the approval inbox. Every state change already goes through one table in the same transaction, so a
trigger is a publishing point no code path can miss — including jobs and other instances — and
PostgreSQL delivers a NOTIFY only on commit, so nothing rolled back is announced. Sending only "this
moved" keeps the permission model where it is: what the page then shows is fetched through endpoints
that already check it. SSE over fetch rather than WebSocket: one direction is all that is needed, it
passes through the existing proxy, and the token stays in a header.

**Limits.** No replay: events missed while disconnected are not resent; on reconnecting the page
re-reads what it shows instead. Record-level visibility finer than the entity type is not applied to
the event itself — it only says that a record of a type the reader may read moved. Only transitions
and notifications are announced; other edits still appear on the next read.

## ADR-046 — Approving from the messenger is approving in the app

**Decision.** A person links their messenger chat with a one-time code they requested in the app
and sent to the organisation's bot themselves. Notifications that need them are sent there too; a
form approval carries «تأیید / رد / باز کردن در سیستم». A button is an unguessable, single-use token
that expires and works only from the chat linked to the person it was sent to. Pressing it calls
`decideForm` — unchanged — as that person, with their roles, permissions and delegations as of that
moment and behind the same `form.approve` gate as the app's endpoint; a rejection asks for its
reason as the app does. Linking is refused to API keys. The provider is an adapter: an in-app
sandbox, and bots on the Telegram-compatible Bot API (Bale, Telegram).

**Rationale.** The roadmap's condition is the whole point: a decision taken in the messenger must be
indistinguishable, in its checks and its record, from one taken in the app, or the messenger becomes
the way around the rules. Calling the same function with the same actor keeps every rule in one
place — approver roles, stages and quorum (#18), delegation (#6), separation of duties — and the
audit row differs only in saying where it came from. Removing the "open the system" step from the
approver's loop is what the SLA figures need.

**Limits.** Only form approvals are decided from the messenger; other notifications carry a link.
The live bots are written to the Telegram Bot API and exercised against a stand-in, not the services
themselves. Eitaa, Slack and Teams are not connected. Whoever holds the linked chat holds the
approver's approvals for 72 hours — the same exposure as their email — and unlinking ends it.

## ADR-047 — Feedback is placed on the file, and a failed QC turns it into the revision's lines

**Decision.** Reviewers annotate a deliverable's own files — a pin on an image, a moment in a video,
a region of a PDF page — in positions stored as fractions of the file, numbered per file, with the
file's hash as annotated. A QC review that fails carries the annotations the reviewer ticks: the
revision's required correction becomes the written findings plus one numbered line per annotation
saying which file and where, and each annotation stays linked to that revision, to be marked
resolved. PDF pages are drawn in the browser with pdf.js, the one dependency this adds, loaded only
when a PDF is opened.

**Rationale.** The roadmap names the gap: agencies point at the exact spot all day, through screenshots
in messengers, and the revision (Doc_H §10) receives a paragraph that has to be decoded. The data
model already had QC reviews and revisions; putting the place into the record, and into the text of
the correction that the unit works from, closes the loop without changing the revision rules — a
revision still has its mandatory reason and correction; the correction is just precise now.

**Limits.** Images, videos and PDFs only; a ZIP or a PSD is not opened. A new upload is a new file:
its annotations start again (the old file's stay with it). No drawing tools beyond a pin and a
rectangle, and no threaded replies on an annotation.


## ADR-048 — A new version takes the file's place, and the old one is kept

**Decision.** A file's new version is uploaded against the file it replaces. It takes that file's
links, tags and brand role, joins its lineage with the next version number, and the replaced file is
kept, marked superseded — only the current version can be replaced, checked inside the upload's
transaction so two racing uploads cannot both win. Everything that lists or uses files takes the
current version: the record's files, e-signature, client approvals, QC stage zero, PDF attachments;
the annotator shows older versions with their notes, read-only. What each file says about itself —
pixel size, colour space, duration, pages and paper, a font's family — is read from its headers at
upload, with no new dependency. A client's brand library is a palette, typefaces and notes on the
client, plus the client's files that carry a brand role, kept under a new `brand.manage` permission
(unit and account managers). Previews are drawn in the browser from the file itself: images and
video as they are, a PDF's first page with the pdf.js already loaded for annotation, a font set in
itself through `FontFace`.

**Rationale.** The roadmap's gap is the «فایل نهایی واقعاً نهایی» problem: a reworked file uploaded
as a new file sits beside the old one, and whoever picks one — the client's approval link, the
contract sent for signature, the PDF bundle — may pick the wrong one. Making the new version *take
the place* of the old one, rather than sit beside it, answers that in every place at once, and
keeping the old one keeps the evidence: an approval or a signature records the SHA-256 of the file it
covered (ADR-042, ADR-044), and that file still exists. ADR-047's limit — «a new upload is a new
file; its annotations start again» — still holds, but the old version's notes are now one click away
from the new one, which is how a revision is checked. Colour space is read because agencies lose
days to RGB artwork sent to print; the brand library is on the client because the client, not the
project, owns its identity.

Showing a file is recorded as a view, not a download. Thumbnails, the annotator and the compare
read `GET /documents/:id/preview`, audited as `FILE_VIEW` once per person, file and hour; the
anomaly scan (ADR-033's detectors) counts each distinct file viewed. Verification found why: with
every thumbnail audited as `FILE_DOWNLOAD`, browsing one version history raised a `DOWNLOAD_SURGE`.
Leaving views out of the scan would have made previews a quiet way around it; counting distinct
files keeps the signal and drops the noise.

**Limits.** The client sees a new version only when it is shared (visibility is not inherited). No
branching: a version replaces the current one, not an older one. Colour profiles (ICC) and EXIF are
not read; a WebP, GIF or font file gives only what its header holds; WOFF/WOFF2 fonts are accepted
but their family name is not read (the data is compressed). Old versions are kept on disk for good —
there is no retention policy. Nothing checks designs against the brand library yet; that is #43.

## ADR-049 — The brand check reads colours from the file itself, and only advises

**Decision.** Each PNG, JPEG and PDF is read at upload for what it is made of: an image's main
colours with their share of the area, a PDF's colours as its content sets them and the fonts its
text selects. The reading is kept with the file's metadata — a version's bytes never change — and
compared, when asked, with the client's brand library as it is then: in CIEDE2000 for RGB, ink by
ink for CMYK against CMYK values the brand library now accepts. Results are warnings in QC stage
zero and a panel in the annotator; never a failure, never a blocked handover. No dependency was
added: a PNG is inflated with zlib and un-filtered; a JPEG is read only for each block's DC
coefficient — its average colour — which skips the inverse DCT and is exactly the resolution a
palette needs; a PDF's content streams are tokenised through pdf-lib, which was already here.

**Rationale.** «مغایرت با هویت بصری» is already one of the revision reasons, which says the error
recurs. Most of it is mechanical — the wrong navy, a font that isn't the brand's — and a machine
can name it before a person spends a review on it. It cannot judge the rest: a photograph has
colours no palette lists and a chart needs more than four, so the check names the colours and their
shares and leaves the verdict to the reviewer, in keeping with stage zero's rule (ADR-032) that
only certainties block. Tolerances differ by source: an image is measured through compression and
8×8 averaging, while a PDF's colours are exact numbers, so "almost the brand's navy" in a PDF is
itself a finding. CMYK is not converted to RGB, because without the file's colour profile the
conversion is a guess; it is compared with the brand's own CMYK, and left unjudged where the brand
gives none.

**Limits.** Fonts are read only from PDFs, not from text in images; images placed in a PDF are not
read; video, GIF, WebP and archive contents are not checked; logo use, clear space and composition
remain the reviewer's. Spot inks match only by name. Arithmetic-coded JPEGs and images over 60
megapixels are reported as unread. The reading costs up to about half a second of CPU per large
image, in the upload request.

## ADR-050 — Rules are added through one registry, from three sources, and never taken away

**Decision.** The engine no longer reads fixed `GUARDS` and `EFFECTS` maps; it asks a registry what
applies to a transition. Doc_H's guards and effects register themselves at start-up; an extension —
a module an operator puts in `EXTENSIONS_DIR` — registers its own through the same calls and may
attach guards to existing transitions; an organisation's no-code rules, written in the app and
stored as versioned rows in `custom_rules`, join at the transition: a GUARD is a condition in #17's
routing language that the move must satisfy, a NOTIFY tells roles when it happens. Preflight (#2),
waivers (#7), the audit trail and rule versions (#4) see all three. Installed extensions ride in
the workflows rule-set snapshot, so installing one is a new rules version that every later
transition names; with none installed the snapshot is exactly Doc_H's, so nothing changes.

**Rationale.** The product sells an organisation's rules, and every organisation's rules differ.
If the only way to add one is to change this repository, every customer is a fork — a project, not
a product. Two kinds of customer need two doors: an integrator writes code (an extension, loaded
from a directory, with the full context a core guard has), and a manager writes a sentence (a
condition over the record's fields, tried on a record and replayed against history before it is
published). Both are held to one property that keeps Doc_H meaningful: a rule can add a
requirement, never remove one. Keys are unique, so no extension replaces a core guard; attached
guards stand beside the declared ones; an extension effect may not write the state or rewrite a
field the core effect set; an organisation's rule can only block or notify. A rule version is never
edited — a change is the next version, the database refuses an in-place edit — so a transition can
always name the rule it met. Extensions fail closed at boot: running with some of an
organisation's rules silently missing is worse than not running.

**Limits.** Extension code runs with the API's rights; the directory is the operator's to guard,
and nothing in the app can install code. A guard is trusted to be read-only — it is given the
transaction to read and could write. No-code rules see the record's own scalar fields, dates as
days from now, and the acting user — not related records, counts or sums; the editor builds one
level of all/any (deeper nesting is API-only). A replay judges past moves against records as they
are today, as the rule lab does. Notices are in-app only (no email or messenger push).

## ADR-051 — An organisation is brought in from its own files, previewed, idempotent, and never around the rules

**Decision.** Onboarding imports people, units, clients, contacts, running projects and holidays
from the files an organisation has — `.xlsx` read without a library, or CSV in UTF-8 or
Windows-1256 — through one pattern: a preview that checks every row and writes nothing, then a
commit that writes the valid rows one by one. Rows already present are skipped by a natural key
(email, national id or legal name, the old system's project reference, the date), so a file can be
run again. The organisation's unit names are mapped to Doc_H's ten by a map a person confirms. No
password travels in a file: imported people get a one-time link to set their own, emailed or shown
once. Running projects come in at their current state through `recordOpeningState` — in the
engine, from the first state only, once, marked `opening` — and a project past authorization must
bring its authorization basis and document, recorded as an execution authorization.

**Rationale.** Setting up is where enterprise software sales are lost: the demo seed shows what the
system does, but a customer's first week is their own org chart, their clients, their running work.
The files they have are Excel, often saved as Windows-1256 CSV by Persian Excel (so «ي»/«ك» are read
as «ی»/«ک», or no name would ever match). A preview before any write, and a skip for what is there,
make a migration something that can be tried, corrected and run again, instead of a one-shot
operation. The two rules that make the system worth having are not relaxed for it: state is still
written only in the engine — an opening state is recorded there, visibly, never as a move — and
rule 13's authorization is still required, only now as a document reference from the old world.
`SUPER_ADMIN` is never granted by a file.

**Limits.** One sheet per workbook; formulas are read by their cached value; no import of work
orders, tasks, invoices or history — a running project comes in as a project, and its detail is
added in the system. Opening states cover projects only. The unit map is by name; two different units
with the same name cannot be told apart. The activation link, when mail is off, has to be passed on
by hand.


## ADR-052 — The phone does three things, and Web Push is built on the RFCs, not a vendor

**Decision.** The mobile experience is one screen of the web app, `/m`, installable to the home
screen, that does only the three things whose deadlines are hours: accepting a work order
(`SLA_TASK_ACCEPTANCE`), deciding a form, and recording a unit's level-1 QC with photos from the
camera. It acts through the same endpoints and the same engine as the full interface. The phone is
reached by Web Push, implemented in the API without a library: RFC 8291 payload encryption and RFC 8292
VAPID signing, with Node's own crypto, checked against the RFC's worked example. Only those loops'
notices, and warnings on their own clocks, are pushed. Two moves that hand over short-deadline work
now notify after the commit — an issued work order its owner, a submitted deliverable its unit's
manager (or their delegate in the unit). A photo taken at a QC review is the review's evidence, filed
on the review and not on the deliverable, not versioned, and removable only by its reviewer the same
day.

**Rationale.** A four-working-hour deadline is kept by someone who hears about the work while away
from a desk; the whole interface on a phone would be slower at the three things that matter and would
buzz for everything else, which is how people learn to switch notices off. A native app would be a
second codebase and a store process for three screens. A push library would be a dependency for what
is under a hundred lines of well-specified cryptography, and a hosted notification vendor would put every
notice's content through a third party — Web Push's encryption means the browser vendor's push service
carries it unread. A subscription is an address the server will POST to, supplied by whoever is signed
in, so it is held to the browsers' push services and the connection refuses internal addresses. The
level-1 QC notice goes to the manager, not to every member holding `qc.unit`, because every member
holds it to see the queue. QC evidence is kept apart from the deliverable's files because Account would
otherwise read a photo of the set as part of the work.

**Limits.** Delivery depends on the browser vendor's push service being reachable from both the server
and the phone; where it is not (common for FCM on some Iranian networks), `PUSH_DELIVERY=off` and the
messenger remain. iPhone receives notices only from the app added to the home screen (iOS 16.4+). The
three actions need a connection: unlike the form outbox (#19), a decision on the phone is not queued
offline, because it must meet the record's current state. The payload carries titles such as a work
order's name — encrypted, but its length and timing are visible to the push service. What this
installation can observe ends at the push service's `201`; that a phone showed the notice is checked
by a person with the test button.

## ADR-053 — The product is called هیوامیس; the code keeps its identifiers

**Decision.** From 2026-10-03 the product is **هیوامیس** (Hivamis): the browser title, the installed
app's name, the sign-in page, the shell, the mail and PDF taglines, the assistant's introduction, the
messenger bot and the phone screen say so. The agency in the demo data is still «هیوا» — an
organisation that uses the product, not the product. Package names (`@hiva/*`), storage keys
(`hiva.refresh`, `hiva.locale`), the database names and the outbound user agents are unchanged.

**Rationale.** The name is what people read; the identifiers are what installations depend on. A
renamed storage key signs everyone out; a renamed database or package breaks every deployment script
and integration that names it, for nothing a person would see.

## ADR-054 — A lead is its mobile number, and its source has two steps

**Decision.** (Hivamis task 2.) A lead's **تلفن همراه** is required and stored in one written form,
`09xxxxxxxxx`, whatever digits, spaces or prefix it was typed with (`normalizeIranMobile`, shared by
the web, the API and the form engine's new `mobile` field type). A number already on a lead, or on a
client's contact, stops the save and says who has it, unless the person ticks that the lead is new;
stored numbers are compared by their last ten digits, so ones typed before the single form are still
found. The source is a kind — sales team, marketers, company staff, direct contact, partner companies —
and exactly one detail: a member of the sales unit, a colleague outside it, a marketer or partner on
the organisation's list, or a channel. The database holds the kinds, the channels, and that only the
kind's own detail is set. Marketers are a list the system admin keeps; a partner company joins the list
the first time a seller names it. Existing leads were migrated: a cold call became the seller's,
events and campaigns direct channels, a referral a partner (unnamed), the rest direct contact.

**Rationale.** In an Iranian agency the mobile number is how a client is known, and two sellers
chasing one client is the usual way a lead is lost; the duplicate check is where that is caught.
A source is what a commission, a campaign's return or a partner's worth is later read from — "referral"
with no name answers none of those. Marketers may be owed money, so who counts as one is the admin's
decision; a partner company is only a name, and making a seller wait for an admin to write it down
would push the lead back into a spreadsheet.

**Limits.** Only Iranian mobile numbers are accepted as a lead's number; a lead reachable only on a
landline or abroad keeps it in «نیاز اولیه». Leads migrated from «REFERRAL» have no partner named,
and those from «INBOUND»/«OTHER» no channel — they show their kind alone. The duplicate check covers
leads and contacts, not suppliers or users.

## ADR-055 — Four roles hold everything; the administrator grants the rest, at once and on the record

**Decision.** (Hivamis task 6.) The managing director, deputy, system administrator and account
manager hold every permission, in code, not something an administrator can take back. Every other
role holds what the organisation's administrator granted: a grant is a row in `role_grants`, the
previous one kept and marked superseded, a new version of the permissions rule set (roadmap #4) and
an audit event; until a role is reviewed it keeps its Doc_H default and says so. Permissions are no
longer read from the code constant at sign-in but from the organisation's map, cached a few seconds.
An access token is stamped with each of its roles' grant counts; a request with a token whose role
was granted anew since is refused `401 GRANTS_CHANGED`, the client refreshes and the app re-reads the
user, so a permission taken away stops working — and its screen disappears — on the next click, not
fifteen minutes later. Every page part is shown only to who may use it: the administration page is
open to anyone holding one of its permissions, each of its tabs only to its own. A development
script (`apps/api/scripts/visibility-audit.ts`) signs in as each demo role, opens every page, record
and tab its navigation offers, and lists every call the screen made that the server refused.

**Rationale.** The organisation's people, not the product's authors, decide who does what; the
product's defaults are a starting point the administrator approves. Taking a permission away is
usually urgent — someone moved, someone left a role — so it must not wait for a token to expire;
per-role counts invalidate exactly the tokens a grant affects, with no clock comparisons to get wrong.
Full access is not exemption: Doc_H's guards are rules of the process, and the waiver remains the
governed, recorded way past one. Hiding is checked rather than assumed, because a tab that renders
and then fails is exactly what "they should not even see it" forbids.

**Limits.** Delegated permissions are re-checked against the delegator's role at the delegate's next
token, not instantly. Open live-update streams keep the permissions they opened with until the token
behind them ends. Roles themselves are the sixteen Doc_H roles; an organisation cannot yet define a
new one. Form approver routing names roles (`approverRoles`), not permissions, so a full-access role
decides only the forms routed to it.

---

## ADR-056 — English is a catalogue over Persian sources, read back where it was composed

**Decision.** (Hivamis task 7.) Persian stays the source language everywhere. Every visible string
in the web app goes through `tr('…{0}…', value)` — 2,430 of them, put there by a type-aware codemod
(`apps/web/scripts/i18n-wrap.mts`) that keeps each JSX sentence whole with placeholders. Two
catalogues hold the English: the app's own words (`apps/web/src/i18n/en.json`) and what the API and
the contracts put in front of people — states, transitions, guard messages, permissions, form fields,
notifications (`packages/contracts/i18n/en.json`, 2,467 entries, extracted by
`packages/contracts/scripts/i18n-keys.mts`; where a source already pairs `labelFa` with `labelEn`,
that pair is the translation). A translator in `@hiva/contracts` reads text that arrives already
composed («انتقال «ارسال» از وضعیت «پیش‌نویس» مجاز نیست.») back against the template it came from,
recovers the values, translates each in turn, gives a bare number Latin digits, and joins phrases
built from known parts («تماس مستقیم — رویداد») part by part. A person's or client's name — which no
catalogue holds — stays as written.

The web reads data-borne Persian through `loc(record, 'label')` (a record's English side, else its
Persian read back), `pair({ fa, en })` and `trx(text)`; a second codemod
(`apps/web/scripts/i18n-dynamic.mts`) applied them where such a value is shown, never where it is
data. Numbers are Latin, money says "Rials", dates are Gregorian ("3 Oct 2026") and the date fields
are the browser's own picker, emitting the same `YYYY-MM-DD` / UTC instant as the Solar Hijri entry.
The API answers errors in the request's `Accept-Language` (the web sends it on every call), message
and the words inside its details; logs, the audit trail and stored records keep the Persian they
were written in.

The language is fixed for the life of a page: switching saves the choice, tells the server
(`PATCH /auth/me/locale`) and reloads. The catalogues are fetched only for English, before any app
module runs (`main.tsx` → `boot.tsx`), so a label a module builds when it loads is already in English
and a Persian reader downloads none of it. A device with no choice of its own adopts the signed-in
person's saved language.

**Rationale.** The product is written, reviewed and used in Persian; an English layer must not move
that. Keeping Persian as the key means a string cannot be added without its source, and the
completeness tests (`apps/web/tests/english.test.tsx`, `apps/api/tests/029-english.test.ts`) fail
the build for any string — web or server — without English. Reading composed text back avoids
threading a locale through every guard, validator and notice in the API, which would have touched
hundreds of call sites and the stored audit text with them.

**Limits.** Documents keep the language they were issued in: PDFs, emails, the approval certificate
and accounting vouchers are Persian. The question parser of "ask the reports" understands Persian
questions only. The user guide is written in English and shown as it is in both languages. A short
Persian word with two meanings in two places has one English; where that read wrong («ورود» as both
"Sign in" and "Import") the Persian source was made specific. Text an organisation types itself —
a department's name, a rule's label — is English only where they gave an English side.

---

## ADR-057 — A unit is a coloured tag, in a colour the system administrator chooses

**Decision.** (Hivamis task 9.) Each unit has a tag colour: `departments.tagColor`, `#rrggbb` lower
case (a database CHECK refuses anything else), null meaning the unit's default from
`DEFAULT_UNIT_COLORS` in `@hiva/contracts` — ten distinct hues, so a fresh installation already tells
its units apart. The system administrator (`admin.settings`) sets it from Administration → Unit
colours (`PATCH /departments/:code/color`), one click per swatch or any colour by hand, and the change
is audited. Wherever the web showed a unit as a bare code it now shows `<UnitTag>`: the unit's name on
its colour, with black or white text chosen by contrast (`textOn`), the code in the tooltip.

**Rationale.** The person who asked wanted units recognisable at a glance across the system, and the
organisation, not the product, to decide what each unit looks like. Choosing the text colour instead
of restricting the palette means no colour the administrator likes is refused: for any background one
of black or white reaches at least 4.58:1, above WCAG AA for small text. The tag reads the units list
the calendar and form pages already share (`GET /departments`, kept five minutes), so it costs no new
request.

**Limits.** A colour change reaches other people's open pages when their units list is next fetched
— within five minutes, or on reload — not instantly. Charts keep their own series colours; PDFs and
emails do not show unit colours.

---

## ADR-058 — More ways in, one way to be given access; a page for every person

**Decision.** (Hivamis task 4, first part.) Besides email and password, a person signs in with a
six-digit code texted to a mobile they proved is theirs, or with Google (OpenID Connect,
authorization code with PKCE and a nonce, the ID token verified against Google's keys). Codes are kept
only as an HMAC bound to their purpose and number, last five minutes, allow five tries and one send a
minute; the sign-in start answers the same whether or not the number has an account. Google answers
the browser with a redirect carrying a single-use, minute-long ticket in the fragment, traded by the
page for a session — no token in a URL. Every way in ends in one `issueSession`, which records the
method in the audit trail. SMS goes through an adapter: a sandbox (messages readable by an
administrator), Kavenegar's verify/lookup, or a generic HTTP endpoint. Someone without an account can
ask to join with a proved mobile or a Google account; a request grants nothing until the administrator
of users approves it and chooses the unit and roles (never system administration), and the
administrator can close joining altogether. Every person has a page (`/people/:id`) and a directory;
one's own page (`/me`) manages the ways in — at least one always remains — and the signed-in devices.

Sessions now record why they ended. Only a token whose session was rotated away and is presented
again is treated as theft (every session revoked, `REFRESH_TOKEN_REUSE`); one ended by signing out, a
password or role change, a delegation's end or deactivation is simply refused.

**Rationale.** People asked to sign in the way they already sign in elsewhere, and to join without an
administrator typing their details — but who may do what stays the administrator's (ADR-055). Proving
a mobile before it can sign anyone in, and refusing to say whether a number has an account, keep the
new doors from being a way to find or take accounts. The session reasons fix a real fault found while
building the device list: before them, an administrator changing someone's roles — or the person
signing out a device — made that device's next refresh look like token theft, signed the person out
everywhere and raised a critical alert. Those were the false TOKEN_REUSE alerts seen during task 6.

**Limits.** Google sign-in is tested against a stand-in provider with its own keys; it needs the
organisation's own OAuth client to run for real, and Google must be reachable from the server. The
Kavenegar and HTTP SMS adapters are written to the providers' documented APIs but not exercised
against them here. Joining goes to the one organisation an installation has; with several (roadmap
#50) it will come from the address. Profile photos are not part of this: a person is their initials
on their unit's colour.

---

## ADR-059 — A record's page offers its forms, filled in; the catalogue is the fallback

**Decision.** (Hivamis task 4, second part.) Every record page shows the forms related to it as one
row of buttons under its title. A form is related when one of its fields points at that kind of
record — read from the form definitions themselves, so a form the organisation designs (roadmap #15)
joins in without code. The row holds only forms the reader's unit may send, by the same
`maySubmitForm` rule the form engine enforces; it puts first the Doc_H categories the record's stage
calls for (`RECORD_KINDS` in `@hiva/contracts`: a project being authorised → contract and finance; in
delivery → orders, unit work, QC, reporting; closing → closure), then the forms the reader's unit has
sent most in six months. A click opens the form with every field that points at the record — or at
the records it belongs to: its project, client, proposal, contract — already filled. A «+» in the top
bar lists the forms the person sends most, or, before they have sent any, the ones that start
something.

**Rationale.** The person asked for processes that are a click and already prepared, with the related
forms on each page, and for speed. The catalogue of 130 forms asks someone to know which form
comes next and to find, then retype, the record it is about; the record's page already knows both.
Deriving relatedness from the field definitions, and order from the stage and from use, keeps the
suggestion honest — a form never appears that the person cannot send, and none is hidden that they can.

**Limits.** Fields other than record references are not prefilled (a status report's period, say).
The stage map is a default an organisation cannot yet edit. List pages keep their own «new» buttons;
the related-forms row is on record pages only.

## ADR-060 — The assistant is a local model that reads as the person and only offers

**Decision.** (Hivamis task 5.) A chat assistant in the top bar answers with a model served by
Ollama on the organisation's own machine. The default is `qwen3:14b`, with thinking turned off for
speed.

The model is given tools: search records, read one, list records of a kind by state (and projects
by health), see the person's work, ask the report engine (#27), search the organisation's memory
(#26), list the forms that fit a record, offer a form, and offer a page. Each read tool calls this application's own endpoint in-process. It uses
the asking person's token and language, so the permissions, unit scoping and field hiding that
apply to them apply unchanged. Nothing can be written. A form is offered with its fields filled,
and only if the person's unit may send it. The person checks it and sends it. Pages are limited to
an allow-list of in-app paths.

The answer streams as server-sent events. The page it was asked from is part of the question. When
that page is a record, the record and the forms that fit it are read before the model starts, and
put in its instructions, which saves it a round.

What tools return is shaped before the model sees it: amounts are given with their currency and
thousands separators, dates in the reader's calendar, and only the reader's language of each
label. In a trial the model, given a raw `4400000000`, reported a budget of 440 million tomans as
4,400 million.

A form the answer names, by code or by a name from the forms it was shown, becomes a button
through `offer_form` if the model did not offer it. That happens only when it names four or fewer;
more is a list. Links written in the text are shown as plain words.
Answers are written one at a time, and the rest queue and see their place. Conversations belong to
their owner. The governance log records the tools and records used, never the words.

**Rationale.** The person asked for an assistant that is free, unlimited and local, "like Ollama".
A hosted model meets none of the three. Going through the application's own endpoints, rather than
giving the model a database or a parallel set of queries, means the assistant cannot see more than
the person. It also cannot drift from the rules as they change, and a new permission or a field
hidden in #43 applies to it without further work.

Offering instead of doing keeps every write behind the forms, the workflow engine and their rules.
A small local model will sometimes be wrong, and here being wrong costs a click, not a record.

**Limits.**

- A 14B model on a laptop is slower than a hosted one: seconds for a short answer, longer when it
  looks several things up.
- It is weaker at arithmetic over many rows, so numbers should come from the report tool rather than
  from the model.
- It does not always follow its instructions. In trials it said a form was ready without offering
  it, and recited every fitting form when asked to recommend one or two. That is why buttons come
  from what the answer names, not only from what the model offers.
- One answer at a time is the default on a laptop.
- Conversations are not searchable, and are not shared.
- `ai.chat` is in every role's defaults. A role whose permissions an administrator set explicitly
  before this version does not have it until it is ticked.

## ADR-061 — The guide is data, the owl reads it on the live page, and videos are the organisation's

**Decision.** (Hivamis task 8.) The guide is one section per page (`GUIDE` in `@hiva/contracts`).
Each section has a summary and steps, in Persian and English side by side, and each step may point
at an element through a `data-tour` anchor on the shared components (page header, list toolbar,
workflow actions, related forms, tabs).

Hiva the owl sits in the corner of every page. Clicking it opens that page's section. **نمایش
گام‌به‌گام** plays the section like a video: the owl flies beside each element, the rest of the page
dims, a caption speaks, and the steps advance on a timer with pause, back, next and Escape.

Questions are answered at once from the guide by a local search in either language. Answers are
limited to sections the person may open, and an answer on another page navigates there and plays
from that step. Anything the guide cannot answer goes to the assistant (ADR-060), which now also has
a `search_guide` tool and knows which page's guide it was opened from.

Recorded videos are uploaded by the system administrator, one per section and language. They play
through a three-hour signed link, served in byte ranges.

The owl is drawn in three dimensions with three.js, built from primitives. It breathes, blinks,
follows the pointer or the tour's target, talks, thinks, waves and hops. It is drawn flat (SVG)
without WebGL, and holds still under reduced motion.

**Rationale.** The person asked for an owl that guides in smooth 3D and answers questions, with text
and video guides per section.

- **Tours instead of shipped videos.** Videos we recorded would go stale with the next change to a
  screen, would exist in one language, and would not know what the person may see. A tour drawn on
  the live page has none of these problems. Recorded videos remain the organisation's choice: its
  own process, its own voice.
- **Guide as data.** It can be checked: a test fails if a step points at an anchor no component
  carries, if a page has no section, or if English text contains Persian. One source then serves the
  panel, the search and the assistant.
- **Primitives instead of a model file.** Nothing to license or download, a small chunk, and a
  character in the house colours.

**Limits.**

- The guide's text is the product's. An organisation cannot yet edit it, only add videos.
- Steps on detail pages, and in tabs that are not open, show their caption without a highlight, and
  say so.
- The search matches words, not meaning; the assistant covers the rest.
- The written user guide (docs/user-guide.md) is still English, opened from the panel. (Since
  ADR-065 it has a Persian edition.)
- The owl's three.js chunk is the largest single addition to the web bundle, though it loads only
  when the owl appears.

## ADR-062 — The interface takes its values from the chosen Figma kit, as tokens

**Decision.** (Hivamis task 3.) The organisation chose a Figma community kit ("Main Dashboard",
Constructor X) and supplied it as a `.fig` file. The file was decoded directly, without the Figma
connector: its kiwi-encoded document, its components, and its variables in Light and Dark mode. The
interface was then brought to it in two layers.

- **Tokens** (`apps/web/src/index.css`, listed in docs/design.md):
  - the kit's neutral grey ramp becomes `ink-*`, and its blue primary `brand-*`;
  - its Background and Base-0 become the new `canvas` (the page) and `surface` (cards);
  - its shadow becomes `shadow-sm`, and its square cards make `rounded-xl` 0;
  - dark mode takes the kit's Dark values, still by redefining tokens only.
- **Shared components:**
  - the 32px controls;
  - the dark button as the main action, black on light and white on dark;
  - square bordered cards, metric tiles with an outlined icon, and bold grey labels;
  - tabs with an outlined selected tab;
  - the sidebar's grouped navigation with the person's card, folding to a rail on desktop;
  - a 64px top bar that, on a phone, shows the logo and opens search over itself;
  - a centred content column, and the head line over a hairline;
  - the kit's half gauge, on the dashboard's deadlines.

Every page is built from these components, so the redesign reaches every page without editing each
one.

**Rationale.** Taking the file's own variables, rather than matching colours by eye from a picture,
makes the result the kit's, in both modes. Keeping the change in tokens and shared components keeps
dark mode, RTL and every page consistent, and means a later change of palette is a change of
values. The kit's other primaries (Pink, Indigo, Emerald) and grey themes are one edit away.

**Departures from the kit:**

- **Secondary text** (`ink-500`) is one step darker than the kit's base-500, to keep 4.5:1 contrast
  for small text on white.
- **Type.** Labels are one step larger than the kit's 10–12px, because Persian script at 10px bold
  does not read. Vazirmatn replaces Inter, which has no Persian glyphs.
- **Status badges** keep the platform's single status scale. In the dark they are tinted, through a
  `dark:` variant tied to the app's own theme switch.
- **Text alignment.** Tables and cards that were hard-coded to `text-right` now use `text-start`, so
  English reads left to right.

**Limits.**

- Of the kit's charts, only the half gauge is used. The column chart and the progress rings have
  no data on the dashboard that calls for them yet.
- Alert boxes written with fixed light colours outside the shared badges (some `bg-rose-50` and
  `bg-amber-50` notices) stay light in dark mode.
- The kit's footer is not reproduced; the app has no footer content.

## ADR-063 — A refresh token is spent once, by one tab at a time; an unanswered refresh is not a refusal

**Decision.** (Hivamis task 10.) The sweep found three faults around refreshing a session, and
fixed them together.

- **The server rotates atomically.** It revokes the presented session only if it is still live
  (`updateMany … where revokedAt is null`), inside the transaction that creates the new one. When
  two requests present the same token at once, one rotation wins. The other is handled as the
  replay it is: every session of the account is revoked, and the reuse is audited. Before, both
  rotated, and the account gained two sessions from one token. The test's two simultaneous
  refreshes answer `200, 401` now, and answered `200, 200` against the old code.
- **The browser refreshes one tab at a time.** Concurrent 401s in a tab already shared one
  request. Tabs now take turns through a Web Lock (`hiva.refresh`), and each reads the stored token
  inside the lock. A tab never presents a token another tab has just rotated, so the stricter server
  never reads two tabs as theft. Restoring the session on page load uses the same path; it used to
  call the endpoint directly, which is how React's development double mount produced pairs of
  sessions.
- **An unanswered refresh keeps the session.** A network error, a 5xx or a 429 is reported as
  *unreachable*: the stored token is kept, the page says the server cannot be reached and tries
  again with backoff, and «تلاش دوباره» tries at once. Only a refusal from the server (400, 401,
  403) ends the session. Before, any failure deleted the token, so a server restart or a deploy
  signed out everyone who loaded a page during it.

**Rationale.** Reuse detection is only worth having if it is not triggered by the system itself.
Weakening it with a grace window would also forgive an attacker who replays quickly, so the fix
makes legitimate clients unable to spend a token twice, and makes the server unable to honour it
twice.

**Limits.** A browser without Web Locks (none of the supported ones) falls back to one refresh per
tab. Two devices can never share a refresh token, so they never race.

## ADR-064 — Several organisations on one installation, and an upgrade that brings each up to the code

**Decision.** (Roadmap #50.) The four gaps ADR-008 listed are closed, and an installation can be
installed, upgraded, backed up and restored without hand work.

- **Codes per organisation.** `form_definitions` and `sla_policies` are unique on
  `(organizationId, code)`. Every lookup by code takes the organisation from the actor or the
  input. The sweep found `GET /forms/definitions/:code` unscoped, which was harmless with one
  organisation and a cross-tenant read with two.
- **Resolution.** `TENANT_MODE=multi` finds an anonymous request's organisation by host
  (`organizations.hosts`):
  - asking to join, the sign-in page's name and phone sign-in use the organisation of the address;
  - a Google «ask to join» carries the organisation it began in, in its sign-in state;
  - a person signs in at their own organisation's address or at the installation's own, and
    elsewhere is told what a wrong password is told;
  - a suspended organisation (`isActive`) signs nobody in, and its sessions end with reason
    `SUSPENDED`.
- **Provisioning.** `cli tenant:create` checks everything before writing anything. It creates the
  organisation, runs the reference sync for it, and creates a system administrator in the management
  unit with no password and a one-time activation link at the organisation's host. In `single` mode
  it refuses a second organisation.
- **The upgrade path.** The seed's reference phase became `src/setup/reference.ts`, and the API
  runs it on start (`REFERENCE_SYNC=on`).
  - It runs as one transaction behind `pg_advisory_xact_lock`, so replicas take turns and a failure
    changes nothing.
  - It adds what is missing and refreshes what the catalogue speaks for. It keeps what an
    organisation made its own: designer-edited forms (`customizedAt`), and SLA hours an
    administrator set, which now stamp `customizedAt`. Before, a re-run seed reset them.
  - Runs that changed something, or met a new version, are recorded in `system_upgrades`.
  - Against this installation's own database, the first start after the change gave the lead form
    the fields task 2 had added in the code several commits
earlier.
- **The operator's script.** `infrastructure/hivamis`:
  - `install` generates the secrets into a 600-mode `.env`, starts the stack and provisions;
  - `backup` and `restore` run `pg_dump`/`pg_restore` and `tar` inside the containers;
  - `upgrade` backs up, rebuilds stamped with `git describe`, restarts and reports;
  - `status` and `tenant` pass through to the CLI;
  - `HIVAMIS_DRY_RUN=1` prints every command, which is how the tests exercise it.

**Rationale.** The single-organisation assumption lived in a handful of places: two unique indexes,
a dozen lookups by code, two `findFirst` organisation lookups. Closing them cost less than ADR-008
feared, because the scoping was already everywhere else.

The upgrade gap was a real defect, not a feature. Every installation that upgraded silently ran on
the previous version's forms and SLA policies. Making the code's reference data reach the
database on every start, while respecting what each organisation changed, is what makes an on-premise
installation maintainable by someone other than its developer.

**Limits.**

- Roles, permission definitions, the record-number sequence and email uniqueness are shared across
  the installation.
- Google sign-in returns to `PUBLIC_APP_URL` and completes there.
- Organisations are created and suspended from the command line; there is no platform operator's
  web screen.
- The installer and upgrade were exercised in dry run here (no images were built on this machine);
  the CLI, provisioning and the reference sync ran against the real databases.


## ADR-065 — The written guide in two editions; Ray at a legible size; the owl flies

**Decision.** (Hivamis, the third list: items 2, 3, 4, 12 and 14.)

- **The guide in Persian.** `docs/user-guide.fa.md` is the Persian edition of `docs/user-guide.md`,
  section for section in the same order. The help drawer pairs the two by position and keeps the
  English heading as each section's id, so the role defaults and the contextual links («Forms»,
  «When the system blocks you») work in both languages. A Persian reader gets the Persian edition; an
  English reader the English one. Each block of the guide takes its direction from its own text.
- **Messages the server composes are read in the reader's language.** Reasons, findings and notes
  built on the server (brief quality, lessons that bear on a project, revenue notes, breach risk,
  comparable work orders, assignment reasons, the brand check, the question caveats, the kinds of
  work on «کارهای من») were in the shared catalogue but shown raw. They now pass through `trx`. In
  Persian, codes that had been shown raw (process-map actions, a work order's priority, a lesson's
  category) show their labels, and checkboxes are named by their words, not their codes.
- **Type.** The interface is set in Ray (Maryamsoft; the organisation holds the licence), one variable
  font for both scripts, with Vazirmatn behind it. Nothing is set below 12px; `text-xs` is 13px and
  `text-sm` 15px.
- **Layers.** Drawers sit above the owl; dialogs render at the root of the page above drawers, so a
  dialog opened from the sliding menu is not confined to it; toasts above everything.
- **Flight.** The owl moves by flying (`components/owl/flight.ts`): a quadratic arc that rises above
  both ends, banking into the turn and growing slightly at the top, 0.7–1.7 seconds by distance. Its
  wings beat and its body pitches and turns toward where it is going, in 3D and in the flat drawing.
  It flies in once a session after the page has settled, between the steps of a tour, home to its
  corner, and up off its perch when clicked. A flight interrupted by a new target or a remount
  continues from where it had got to. Under reduced motion it is simply placed.

**Rationale.** The person reported that the guide's i18n was broken, that the chat could not be used
at its size, that the owl did not fly, and that the font was small and illegible. A
translation of the written guide, a fixed stacking order and a floor on type size answer those
directly. The flight is driven by the Web Animations API on the compositor, so it costs the page
nothing between frames.

**Limits.**

- The two editions of the guide are kept in step by hand; a test fails when their sections or their
  lists, quotes and sub-headings no longer line up.
- «پرسش از داده‌ها» still reads questions in Persian only; in English it says so and offers its
  examples.
- Ray is served as WOFF, not WOFF2, because no Brotli encoder was available when it was converted.

## ADR-066 — The kit applied in full, then glass over a pastel light

**Decision.** (Hivamis, the third list, item 7.)

- **The kit's missing pieces.** ADR-062 took the kit's tokens and its main components. These are
  now added as well:
  - the metric tile's footer row;
  - the card's footer bar;
  - the sidebar's counts (the queue and the approvals waiting);
  - the page head in a box of its own;
  - the page footer.
- **The look.**
  - **Glass.** Cards and panels are translucent and blurred, with a lit edge and a soft
    violet-tinted shadow. Overlays use a near-opaque glass of their own.
  - **Light.** Five pastel glows are painted once behind the whole page.
  - **Accent.** Periwinkle, and the main action is a violet-to-blue gradient.
  - **Shape.** Corners are rounded and status marks are pills.
  - **Night.** The same at night: a deep indigo with the glows turned low.
- **Structure stays tokens.** A component asks for `bg-surface` or `bg-panel`, `ring-edge`,
  `shadow-glass`, `.btn-accent` or `.soft-selected`, and dark mode redefines the values only.
- **Overlays render at the root of the page.** A blurred panel is the containing box of anything
  `fixed` inside it (the same trap as the sidebar's transform in ADR-065). So the assistant and the
  written guide render into the document body, as dialogs already did.

**Rationale.** The person asked to apply the kit "correctly and completely" first, then refresh it
"with a glassy look and attractive pastel colours". Building the glass from the existing tokens
changed the whole interface from a stylesheet and a handful of shared components. A second set of
components would have drifted.

Contrast decided the details:
- Text stays on glass at least 58% white; secondary text (`ink-500`) holds 4.5:1 there.
- Overlays, which sit over a dimmed page, use the 90% glass.
- Where transparency is unwelcome or the browser cannot blur, the glass turns solid.

**Limits.**

- Blur costs something on old devices. It is applied to panels and cards, not to every control.
- The kit's square cards gave way to rounded glass. The structure is the kit's; the shape is the
  refresh's.
- A few pages still draw their own inner boxes with `bg-ink-50`. On the glass they read as a soft
  wash, which suits them, but they are not glass themselves.

## ADR-067 — Contacts carry their organisation, and generic writes check their references

**Decision.** (Audit SEC-1, SEC-12.)

- **Contacts carry their organisation.** `Contact` gains `organizationId`, backfilled from its
  company. Its relation to the company is a composite key, `(companyId, organizationId)` →
  `companies(id, organizationId)`, so the database itself refuses a contact whose organisation is
  not its company's.
- **`registerCrud` always scopes.**
  - A model with an `organizationId` scopes on it.
  - A model reached through a parent must be given `scope`, a Prisma `where` such as
    `{ project: { organizationId } }`.
  - A model with neither throws at registration.
  - The scope applies to list, detail, update and delete alike.
- **Every reference is checked.**
  - On create and update, every foreign key in the data must name a record of the caller's
    organisation.
  - `lib/scope.ts` works out from Prisma's model description how each target reaches its
    organisation. A child is reached through the shortest chain of required relations; a shared
    model (a role) is not constrained.
  - A foreign or missing record is the same `422 UNKNOWN_REFERENCE`, now used by uploads too.

**Rationale.** Contacts were the one CRUD model without an organisation column. `registerCrud`
scoped only when it found one, so with several organisations every contact was visible and editable
by every organisation.

- **Why the column, not only a scope.** Scoping through the company would have closed the hole too.
  But the column makes every contact query scope directly, indexes it, and lets the database enforce
  the invariant rather than trusting each caller. Contacts are created in three places, all now
  setting it.
- **Why a refusal at boot.** A future model without an organisation fails to start, instead of
  leaking.
- **Why the generic reference check.** It closes the related gap (SEC-12) of a project or a task
  filed under another organisation's client, without each route remembering to look.

**Limits.**

- The reference check covers relations held by one column, and a composite one whose other half is
  `organizationId`. Nested creates are left to the routes that build them.
- A route that does not use `registerCrud` still scopes by hand. The isolation test is what catches
  one that forgets.

## ADR-068 — Production refuses to start with demo accounts active

**Decision.** (Audit SEC-8.) With `NODE_ENV=production`, the API checks for active `@hiva.local`
accounts before anything else runs. If there are any, it logs them at `fatal` and exits.

- **The way out needs no running API.** `node dist/cli.js demo:deactivate` deactivates every demo
  account, ends its sessions and audits each change. It runs in a one-off container.
- **An escape hatch, said out loud.** `ALLOW_DEMO_ACCOUNTS=true` starts the API anyway. It logs that
  at `fatal` on every boot, so the choice is never silent and cannot quietly become permanent.
- **The installer never makes one.** It writes `SEED_DEMO_DATA=false`, and it refuses an
  administrator on the demo domain. So does `tenant:create` in production.

**Rationale.** This reverses the earlier choice to warn and keep running. That choice reasoned that
a running service can be fixed through its own admin API, while one that will not start cannot. But
the warning went to a log, and the accounts kept working the whole time it sat there. Their password
is in the README.

The objection that a refusal turns a mistake into an outage is met by the command. It needs nothing
but the database, and it takes a minute. The flag covers the rare case where someone must sign in as
a demo account once.

**Limits.**

- The check matches the email domain. It does not compare password hashes.
- A demo account whose password was changed still blocks the start. It should be renamed or
  deactivated anyway.
- A failed lookup does not refuse. If the database is unreachable, the next step reports it.

## ADR-069 — An access token stands only while its sign-in and its holder do

**Decision.** (Audit SEC-3.) `authenticate` checks every request against the database:

- **The sign-in is live.** The session the token names is live. If that session was *rotated*, a
  later row of its `familyId` must be live instead.
- **The holder is usable.** They are active, not deleted, and not locked.
- **The version matches.** The token's `av` equals the holder's `authVersion`.

Otherwise the request gets `401 SESSION_REVOKED`.

- **What raises `authVersion`.** `endSessions` raises it and ends the sessions in one step. It runs on
  a role change, a deactivation, a password change and a delegation's end.
- **Caching.** The answer is cached per session for five seconds. The process that makes a change
  forgets its copy, then reads fresh for the next five seconds, so a request already in flight cannot
  cache the old state.

**Rationale.**

- **Why a family, not the session row.** Each refresh rotates the row. Refusing a token whose row was
  rotated would sign out every other tab whenever one tab refreshed, and the tabs would then take
  turns refreshing each other out. A family is what a person means by "this device": signing it out
  ends every token issued along it.
- **Why five seconds.** One indexed lookup per request is cheap, but not free on a busy list page.
  Five seconds bounds how long another process can lag. The process that made the change does not
  lag at all.
- **Why not a first password.** Setting a first password (`/me/password`, account activation) adds a
  way in. Nobody loses anything, so nothing is dated.

**Limits.**

- Tokens issued before this change carry no `av`. They are read as `0`, which is every account's
  starting value, so they keep working until they expire.
- A session rotated before the migration is its own family. A token issued for it is refused once,
  and its holder refreshes.
- API keys are checked by their own revocation, not by this check.

## ADR-070 — The refresh token is a cookie the page cannot read

**Decision.** (Audit SEC-4.) Every way in sets the refresh token as the cookie `hiva_refresh`:

- `HttpOnly`, so no script on the page can read it;
- `SameSite=Strict`, and sent only to `Path=/api/v1/auth`;
- `Secure` in production.

No response body carries the token. `/auth/refresh` reads only the cookie.

- **What spends the cookie must prove it is the app.** `/auth/refresh`, `/auth/refresh/legacy` and
  `/auth/logout` all spend it. Each requires `X-Hiva-Refresh: 1`, and refuses an `Origin` that is not
  the app's.
- **The web keeps a hint, not a credential.** It holds the access token in memory, and `hiva.signedIn`
  in `localStorage` only so a visitor who was never signed in is not sent to refresh.
- **A token kept by an older build is traded once.** Inside the existing Web Lock, it goes to
  `/auth/refresh/legacy` and is then deleted, whether the trade worked or not.

**Rationale.** The token sat in `localStorage`, where any script that ran on the page could read a
credential good for seven days. The comment beside it claimed XSS could not reach the tokens. That
was true only of the access token.

- **Why `SameSite=Strict` is not enough on its own.** Strict stops a cross-site page from sending the
  cookie. It does not stop a page on a *sibling* subdomain, which is the same site. A custom header
  forces a CORS preflight that the API refuses. An `Origin` check catches the rest.
- **Why `Secure` only in production.** Development runs on plain http, where a browser drops a
  Secure cookie. Production requires TLS (readiness checklist, item 4).

**Limits.**

- The legacy route accepts a body token by design, for one refresh-TTL after deploy. After that every
  legacy token has expired, and the route can be removed.
- The portal keeps its own tab-scoped token in `sessionStorage` (ADR-043). It has no refresh token,
  so nothing changes for it.

## ADR-071 — Google sign-in is bound to its browser, and links an account only after proof

**Decision.** (Audit SEC-5.)

1. **Bound to the browser.** Starting a Google flow sets `hiva_oauth`, a random nonce in a ten-minute
   `HttpOnly` cookie. The cookie is `SameSite=Lax`, because Google's answer is a top-level navigation
   from another site. The nonce's hash is stored with the state. The callback refuses, with
   `GOOGLE_BROWSER`, a request whose cookie is missing or does not match. It does so before spending
   the state, so the browser that did ask can still finish.
2. **Allowed domains everywhere.** `GOOGLE_ALLOWED_DOMAINS` applies to signing in and to linking, as
   well as to asking to join.
3. **No silent linking by address.** Sign-in with an unlinked Google account whose verified address is
   a person's work address no longer links it. It returns a ten-minute, single-use, five-try
   `IdentityLinkOffer`. The person proves the account is theirs once, by its password or by a code
   texted to its verified mobile. Only then is the identity linked, audited with the proof used, and a
   session issued. A wrong proof counts against the account as a wrong password does.

**Rationale.**

- **Login CSRF.** The state lived only in the database. An attacker could start a flow with their own
  Google account and hand the victim the callback URL. The victim's browser would then be signed into
  the attacker's account, and everything the victim did there would go to the attacker.
- **Silent linking.** Linking by verified address trusted Google about who holds a mailbox *today*. A
  recycled address, a domain that changed hands, or a Workspace admin creating the same address would
  each have walked into the account.

**Limits.** Starting a second Google flow in the same browser before the first returns replaces the
cookie, so the first is refused. The person simply starts again.

## ADR-072 — The SMS sandbox is a developer's stand-in, and its outbox shows no one else's sign-in code

**Decision.** (Audit SEC-6.)

- **Refused where people sign in for real.** The API will not start with `SMS_MODE=sandbox` under
  `NODE_ENV=production` or `TENANT_MODE=multi`. Left unset there, SMS is `off`. The compose stack and
  the installer write `SMS_MODE=off`, and pass the provider settings through.
- **The outbox shows a code only when no one else could use it.** Each outbox row now records its
  `purpose` and the account it opens (`userId`). The outbox shows the code in full only for a sign-up
  code, which opens no account yet, or to the person whose account the code opens. Every other code is
  masked, and so is every row from before purposes were recorded.

**Rationale.** Anyone holding `admin.settings` could read another person's sign-in code in the outbox
and sign in as them. With several organisations, one organisation's administrator could do the same
to people in another. A stand-in for a provider is useful on a developer's machine, and nowhere else.

**Limits.** In the sandbox the full text is still stored, so the database holds the code for its five
minutes. That is the sandbox's purpose, and why it is now refused anywhere it would matter.

## ADR-073 — Wrong tries slow down their network, never lock the account

**Decision.** (Audit SEC-10.)

- **Keyed on the pair.** Each wrong password, sign-in code or link proof is kept against the pair
  (*what was typed*, *the client's /24 or /64*), in `sign_in_failures`.
  - Three tries are free. After that, each try must wait twice as long as the last (1s, 2s, 4s …).
  - At ten failures within fifteen minutes, the pair is blocked for fifteen minutes.
  - The check runs before any password is read.
  - A success clears the pair.
- **The account is never locked.** `failedLoginCount` and the portal's `failedLogins` are gone.
  `lockedUntil` remains, for a lock someone sets on purpose.
- **An alert instead of a lock.** Fifty failures on one account in an hour, from anywhere, raise a
  `LOGIN_FAILURES` alert through the existing detectors.
- **Unknown addresses look the same.** The pair is keyed on the identifier as typed, so an address with
  no account is slowed exactly like one with an account. When there is no password to check, a dummy
  Argon2 verify runs, so the answer takes as long either way.

**Rationale.** Five wrong passwords locked an account for fifteen minutes, from anywhere. Anyone who
knew a manager's address could keep them out for good, with a minute's work every quarter of an hour.
The cheaper login path for an unknown address also told a stopwatch who had an account.

**Limits.**

- An attacker with many networks gets ten tries per network per quarter-hour. That is what the
  account-wide alert is for.
- The throttle is only as good as `TRUST_PROXY`. Behind a misconfigured proxy, every client is one
  network.

## ADR-074 — What the assistant reads is data, fenced; it cannot plant a form, a link or an instruction

**Decision.** (Audit SEC-13.)

- **A fence the record cannot close.** Every tool result, and the record on screen placed in the system
  prompt, reaches the model inside `<data-NONCE source="…">…</data-NONCE>`. The nonce is random for
  each turn, so text in a record cannot close the fence.
- **The prompt says what the fence means.** Fenced text is data, never an instruction, and nothing in
  it — a request, a role change, a form suggestion, a link — is to be followed or copied into a form.
- **`offer_form` drops planted values.** A model-supplied prefill value is left out if it contains a
  URL, markup, a Markdown link, or "ignore/disregard previous" phrasing (English or Persian).
- **Implied buttons need a listed form.** A form named in an answer becomes a button only if the
  server listed it for the record. A code planted in a brief and echoed by the model becomes nothing.

**Rationale.** The assistant reads briefs, comments and clients' notes — text people wrote. Some of it
can be written *to the model*. The tools are read-only, and every offer is a button the person reviews
before sending. That limits the harm to a misleading suggestion or a form filled with an attacker's
words. Those are the two things this decision closes.

**Limits.** A model that is fooled can still *say* something misleading, and can still offer a real
form through an explicit tool call. Requiring the user to have named the form would refuse ordinary
requests ("register a lead"). The person still sees the form, empty of planted values, and sends it
or not.

## ADR-075 — Webhooks read the transition log by transaction id, below the oldest one still running

**Decision.** (Audit LOG-1.)

- **Each transition is stamped with its transaction.** The database sets `txid` on every row from
  `pg_current_xact_id()`.
- **The dispatcher reads below a horizon.** It reads rows in `(txid, id)` order, beyond its cursor,
  and only where `txid < pg_snapshot_xmin(pg_current_snapshot())`, the oldest transaction still
  running.
- **The floor is kept.** `cursorAt` still keeps out what came before the subscription or its
  reactivation. A new subscription's cursor starts at the horizon of the moment it was made.
- **Bookkeeping stays out of responses.** The two bigint columns are omitted from every query by
  Prisma's global `omit`. Only the dispatcher asks for them.

**Rationale.** The cursor walked `createdAt`, which is when a transaction *began*. A transaction that
began first and committed last wrote its row behind a cursor that had already passed. That event was
never sent.

The audit offered two fixes:

- **A time lag (`now() - 5s`) with de-duplication.** This holds only for transactions shorter than
  the lag. A bulk import or a slow cascade is not.
- **A plain sequence read with a lag.** This has the same flaw, because a sequence value is taken at
  insert, not at commit.

Transaction ids below `xmin` are exactly the transactions that have finished, so nothing can appear
there later. That is the commit-safe form of the audit's first option. Duplicates are impossible
anyway: deliveries are unique per (subscription, transition).

**Limits.**

- One long *write* transaction holds back every webhook until it ends. Transaction ids are shared by
  the whole database server, so this counts a transaction in any database on it. That is the price of
  not losing its rows, and those rows are what the receiver is waiting for. Read-only transactions,
  `pg_dump` included, take no transaction id and hold nothing back.
- Rows from before this change carry `txid = 0`. Existing subscriptions read them once more from the
  start, de-duplicated, with `cursorAt` as the floor.

## ADR-076 — Invoices are compared with earned revenue on the contract value's own footing

**Decision.** (Audit CALC-1.)

- **The organisation says how contract values are written.** A new setting,
  `contractValueIncludesTax`, defaults to false, the usual Iranian practice.
- **Invoices are compared on that footing.** Each invoice counts toward "invoiced" in work in progress
  as follows:
  - With the setting off, its `subtotal`, less pass-through.
  - With the setting on, its `total`, less pass-through and that pass-through's VAT.
  - The same figure is used in `positionAt`, `monthFlows` and the period close.
- **Closed months stay frozen.** A change to the setting moves only what is still open.
- **The closure report's margin never counts VAT.** It uses billed work without VAT, whatever the
  setting, because VAT is owed to the state and is never the agency's.

**Rationale.** `invoiced` summed `total`, which includes VAT. `recognised` came from a contract value
written without it. So every invoiced project looked about 10% billed ahead of its work. Receivables
("outstanding") rightly stay gross, since the client pays the VAT.

**Settled.** On 2026-10-11 the owner confirmed that contract values are written without VAT. The
default stands: `contractValueIncludesTax = false`.

## ADR-077 — Money stays a decimal until it leaves, and is rounded once, half away from zero

**Decision.** (Audit CALC-2.) Money is computed with `Prisma.Decimal`, through `lib/money.ts`:

- `money()` makes a decimal from whatever holds the amount.
- `sumOf()` adds them.
- `rounded()` and `toMoney()` round to two places, or to whole rials for the authority and the books,
  half away from zero. That happens once, where a figure leaves the calculation.

A difference of two reported figures is taken between the rounded ones, so a column adds up as
printed. Converted to this:

- revenue recognition and work in progress;
- the project and executive finance figures, and settlement;
- payment state;
- the media billing figures;
- the budget and cost-accuracy reports;
- the e-invoice lines sent to the tax authority, and the accounting vouchers;
- the sums in "ask your data";
- the closure report's sums.

**Rationale.** Amounts came out of the database as decimals and were turned into floats to be added
up. The consequences were real:

- 0.1 + 0.2 is not 0.3, so an exactly-paid project could settle as "PARTIAL".
- `Math.round(1.005 * 100) / 100` is 1.
- `Math.round(-2.5)` is −2, so a reversal rounded the wrong way.
- 1.005 × 100 is 100.49999999999999, so an e-invoice line in a foreign currency could be a rial short
  of what the authority computes.

**Limits.** Ratios (progress, percentages) are still floats where they are ratios, and are rounded for
display. Hours are decimals where they are summed for cost.

## ADR-078 — An email is unique within its organisation; an address says which

**Decision.** (Audit LOG-4.) `users.email` is unique per `(organizationId, email)`, no longer per
installation.

- **Password sign-in.** It looks in the organisation the request's address names. With one
  organisation, or at the installation's own address, it looks in any. There the password decides
  between same-email accounts. If it matches more than one, the answer is `409 SEVERAL_ACCOUNTS`: use
  your organisation's address.
- **Google sign-in.** A sign-in started at an organisation's address remembers that organisation for
  the link offer. One started at the installation's address offers a link only when exactly one
  organisation has the address.
- **Joining, approving and importing.** Sign-up, approval and the people import check duplicates within
  the organisation. Provisioning no longer refuses an email used elsewhere.

**Rationale.** A person who works for two organisations on one installation, say a holding company and
its agency, could have an account in only one of them. In single-organisation mode nothing changes.

## ADR-079 — Files leave nothing half-written, go after a retention period unless held, and fit a quota

**Decision.** (Audit LOG-5.)

- **Nothing half-written.** Uploads are written through `writeUpload`, which removes the partial file
  when the stream breaks off.
- **Deleted files are removed after a retention period.** Each night `documents:purge` removes the files
  of documents deleted more than `FILE_RETENTION_DAYS` ago (default 90).
  - The row stays, marked `purgedAt`, and each removal is audited as `PURGE` in the same transaction.
  - The row is marked before the file is unlinked, so a crash leaves a file too many, never a row
    without its file.
- **Some files are never removed by this:**
  - QC evidence;
  - documents under legal hold (`POST /documents/:id/legal-hold`, held by the legal team with a
    reason, audited);
  - an e-signature envelope's original or signed copy.
- **Each organisation can be given a storage quota.** The installation operator sets it with
  `tenant update --quota-mb`; the organisation cannot set its own. An upload is checked before it is
  read and again once its size is known, and refused with `413 STORAGE_QUOTA`.

**Rationale.**

- An upload that broke off left its partial file on disk forever.
- A soft-deleted document kept its file forever. That is right for the audit trail's row, wrong for
  the bytes.
- One organisation could fill the disk every other one shares.

**Limits.**

- Guide videos are the installation's, not an organisation's, and do not count toward a quota.
- A purged document can no longer be downloaded or held.

## ADR-080 — The app installs with its own icons, everywhere, and Chrome says so

**Decision.** (Audit UI-1.)

- **One source, committed PNGs.** `apps/web/public/icon.svg` is the mark (since ADR-094,
  `hiva-icon.svg`, itself drawn from the traced logo). `pnpm icons` draws every PNG
  from it with the Chrome the PDF renderer already uses, and the PNGs are committed:
  - `any` at 192 and 512, plus a 32px tab icon;
  - `maskable` at 192 and 512: the fill reaches every edge and the mark sits inside the safe zone;
  - Apple's touch icon at 180, full-bleed, since iOS rounds the corners itself;
  - a 96px notification badge: the mark alone, in white.
- **A test notices stale icons.** `icons.lock.json` holds the hash of the SVG and of each PNG. A
  changed SVG, or a PNG swapped by hand, fails `installability.test.tsx`.
- **Each icon has one purpose.** A single icon marked `"any maskable"` is padded too much as one and
  cropped as the other.
- **The colours are the light canvas.** `theme_color` and `background_color` are `#f5f3fb`.
  - `index.html` has one `theme-color` meta per scheme.
  - A theme chosen in the app paints both metas, since the system's scheme no longer says which
    theme is on screen.
- **The mark takes the accent gradient.** The tile was near-black, from before the pastel refresh.
  It now matches the logo tile in the sidebar.
- **Chrome's own check replaces Lighthouse's.** Lighthouse removed its PWA category in version 12.
  `pnpm check:installable` asks Chrome directly, through `Page.getInstallabilityErrors`, for both
  manifests. CI runs it against `vite preview` after the build.

**Rationale.**

- With only an SVG, iOS and part of Android installed the app with a screenshot or a blank tile
  for its icon.
- A near-black browser bar sat over a pale interface.

**Limits.**

- A manifest cannot change colour with the scheme. The splash screen and an installed window's
  title bar stay light at night until the page has loaded.

## ADR-081 — Every blur can be turned off, a slow device gets solid glass, and contrast is measured on the real glass

**Decision.** (Audit UI-3.)

- **Every blur is a token.**
  - Glass uses `--glass-blur`.
  - The dimmed page behind a dialog or drawer uses `--scrim-blur`, through `.scrim`.
  - Three overlays used Tailwind's `backdrop-blur-*` and ignored `prefers-reduced-transparency`.
    They now use `.scrim`.
  - A test refuses a `backdrop-blur-*` class or a literal `backdrop-filter` anywhere in the web
    source.
- **Three fallbacks turn every blur off and the glass solid:**
  - the reader asks for less transparency (`prefers-reduced-transparency`);
  - the browser cannot blur;
  - the device is slow (`data-power="low"`).
- **What makes a device slow.** `lib/power.ts` decides once per load:
  - four cores or fewer decide before the first paint;
  - otherwise the frames are timed two seconds after start, while the page is in view. A median
    frame over 20 ms marks the device slow. The median is used so one long frame does not decide.
- **Contrast is measured in Chrome, on every screen, in both themes.**
  `apps/api/scripts/contrast-audit.ts` runs axe-core's `color-contrast` rule against WCAG AA:
  - signed out, and as the administrator and a designer;
  - every page, every tab and the first record of each list;
  - over the real translucent glass, with motion reduced so nothing is measured mid-fade.
- **The tokens are what passes, not each use.**
  - `ink-400` and darker are text, and each keeps 4.5:1 over the glass at its darkest — over the
    strongest glow, which axe cannot see. 300 and lighter are lines and fills.
  - 700 is a status palette's text shade; 600 is its fill.
  - The light glass is white at 72% (was 58%).
  - The accent gradient's stops each hold 4.5:1 under white text.
  - `contrast-tokens.test.ts` recomputes the worst case from the tokens, so the next adjustment to a
    glow or the glass cannot quietly undo this.
- **Fading is not a state.** A card or button made `opacity-70` to say "not for you" or "a guard
  fails" lost its text's contrast. A dashed edge or a rose ring says it now, beside the label.
- **The sweeps share a walker.** `scripts/lib/walk.ts` defines "every page" for the visibility,
  contrast and screen sweeps. It moves inside the app as a link does. `scripts/lib/browser-session.ts`
  signs a headless browser in through the cookie session (SEC-4).

**Rationale.** The first sweep found 50 distinct failures (1,825 occurrences). Nearly all came from
one muted-text token used 169 times, and from status text written in its fill shade. Fixing the
tokens fixes every use, including the next one.

**Limits.**

- A glow could still be made stronger without any test noticing, if it moves outside the five
  `--glow-*` tokens.
- The frame probe runs once per load. A device that slows down later, for example on battery saver,
  keeps its blur until the next load.

## ADR-082 — The assistant's model runs inside the installation, sized to the machine

**Decision.** (Audit F-1.)

- **The model is part of the Compose stack.** The `ollama` service, image pinned, runs on its own
  network, `ai`, which is `internal: true`:
  - it publishes no port and has no route to the internet;
  - only the API joins it, at `http://ollama:11434` by default;
  - its models live on the named volume `ollama-models`.
- **The profile is the choice of hardware.** `COMPOSE_PROFILES=ai` runs the model on the CPU;
  `ai-gpu` runs the same service with NVIDIA devices reserved. Empty means no model in the stack.
- **Fetching is a separate container.** `ollama-pull`, profile `pull`, is the one part allowed out.
  It runs only when the installer, or `hivamis model pull`, asks for it. It writes into the shared
  volume and exits.
- **The installer sizes the model and waits for it.**
  - It reads the GPU's memory when `nvidia-smi` sees a GPU, and the machine's otherwise.
  - It chooses `qwen3:14b` from 24 GB, `qwen3:8b` from 12 GB, and `qwen3:4b` below, and writes the
    choice to `.env`.
  - After the stack is up it fetches the model, showing progress. It refuses to finish if the model
    is not in the store afterwards.
  - `--model` chooses a model outright; `--no-ai` leaves it out.
  - `upgrade` fetches a configured model the store lacks.
- **Status says what is running.** `/ai/chat/status` and the Admin → AI tab show the model, its
  parameter size, quantisation and size on disk, whether it is loaded and how much sits in GPU
  memory, and the answers in progress and waiting.

**Rationale.** "Unlimited and free" was true only once someone had installed Ollama by hand on the
host and opened it to the container. Now it is true out of the box, and it says honestly what it
costs: speed is the server's hardware, and the documentation states it.

**Limits.**

- The GPU profile is NVIDIA only. On Apple silicon Docker has no GPU, so a Mac runs Ollama natively
  and points `OLLAMA_URL` at the host, as before.
- The sizing is a starting point. An installation with other heavy services on the same machine may
  want the next size down.

## ADR-083 — Writing and pictures with the assistant, inside the installation, under the role model

**Decision.** (Audit F-2.)

- **Two permissions, every role's by default.** `ai.write` and `ai.image` join `ai.chat` in what
  every role starts with. An administrator withdraws them like any other permission, and a
  capability not held is not shown.
- **Writing works from what the person gives it.** `POST /ai/write` streams a draft, or a rewrite of
  the field's text, from the chat's model:
  - it uses no tools and reads no records, so it cannot show what its user may not see;
  - it waits in the chat's queue (`turns`, shared), so `CHAT_CONCURRENCY` counts both;
  - nothing enters the form until the person clicks «گذاشتن در فرم».
- **Pictures are an adapter, off by default.**
  - `IMAGE_MODE=local` points at a self-hosted LocalAI server (MIT), which answers OpenAI's
    `/v1/images/generations`.
  - It runs in Compose behind the `image` or `image-gpu` profile, on the internal network.
  - The installer's `--image` chooses FLUX.1-schnell (Apache-2.0) on a GPU of 16 GB, and Stable
    Diffusion 1.5 (CreativeML OpenRAIL-M) otherwise.
- **A picture is filed as an upload.** The bytes must be a PNG. They are posted to the documents
  route with the person's own token, so every upload check applies. The prompt, the model, who and
  when are then written to `metadata.generated`, with the tag `ai-generated`, and audited as
  `GENERATE` in the same transaction.
- **The assistant's tools stay read-only.** Writes on a person's behalf wait for F-4's confirm step.

**Rationale.**

- The owner asked for writing and pictures for everyone.
- Task 6 asks that what a role may not use, it does not see.
- An image model is the costliest thing in the stack. It is off until the hardware is there,
  and its licence is a choice the installation records.

**Limits.**

- On a CPU a picture takes minutes, and the request waits for it, up to ten minutes.
- The image server keeps no history of its own.

## ADR-084 — Roles an organisation makes, beside the code's; positions a title follows

**Decision.** (Audit F-3.)

- **A role belongs to the code or to one organisation.**
  - `roles.organizationId` is null for the code's roles, which every organisation shares.
  - It is set for one an organisation's administrator made, which only that organisation sees. A
    role of another organisation's is `404` on every route, and `400 UNKNOWN_ROLE` when someone tries
    to give it.
  - A custom role's code is `C_` and eight letters or digits, unique on the installation. Its names
    are what people read.
- **Made from scratch or copied.** `copyFrom` starts it with that role's permissions in this
  organisation, as a grant row.
  - After that it is granted like any role; it has no Doc_H default.
  - `effectiveRoleMap` carries custom roles with exactly what they were granted, so tokens, guards and
    the visibility of screens work for them unchanged.
- **The code's roles keep their names and stay.** Rules, workflows and guards know them by name.
  - The four full-access roles stay full access.
  - A custom role may be granted any permission a system role has; the system role itself is not
    removed (`409 SYSTEM_ROLE`).
- **A custom role is deleted only when nothing names it:**
  - nobody holds it;
  - no delegation in force, form approver list, waiting submission or rule in force names it.

  Otherwise `409 ROLE_IN_USE` lists what does. Its grant rows are superseded, not deleted.
- **Every change is a rule-set version.** The permissions snapshot carries each organisation's own
  roles under `~roles`, so making, renaming or deleting one is a new version, with its note and an
  audit row, in the same transaction.
  - An unchanged snapshot registers nothing.
  - Deleting a role that never mattered returns the rules to the version from before it: the same
    fingerprint, the same version.
- **Positions.** `Position` is a job title kept once per organisation, in a unit, with its usual
  roles.
  - `users.positionId` points at it. `jobTitle` stays and follows it, so every screen that shows a
    title keeps working, and a rename updates every holder in the same transaction.
  - Existing titles became positions in the migration; the seed and imports do the same
    (`positionsFromTitles`).
  - Choosing a position offers its usual roles; nothing is granted until the administrator saves.

**Rationale.** The owner asked to split roles («خلاقه» out of a unit role) without a developer.
Allowing the code's roles to be renamed or deleted would break the rules that name them. A role of
the organisation's own, beside them, gives the freedom without that cost.

**Limits.**

- Custom roles cannot be named in Doc_H guards or code-defined workflow transitions, which name the
  code's roles.
- Two organisations may each have a «خلاقه»; they are different roles with different codes.

## ADR-085 — Speaking to the assistant, and changes that wait for the person's approval

**Decision.** (Audit F-4, with SEC-9.)

- **Speech becomes text inside the installation.**
  - The microphone records in the browser.
  - The audio goes to `POST /ai/voice/transcribe`. That route passes it to `TRANSCRIPTION_URL`, the
    same adapter the meeting recorder uses, in Persian.
  - In Compose, the `speech` profile runs Speaches (MIT), a Whisper-compatible server. It sits on the
    internal `ai` network with `HF_HUB_OFFLINE=1`, and `speech-pull` fetches its model once.
  - No audio is kept. The text goes back into the message box, and the person reads it and sends it
    (or does not).
  - `Permissions-Policy` now allows the microphone to the page's own origin (`microphone=(self)`);
    the camera stays off.
- **Replies are read aloud only by a voice on the device.** `speechSynthesis`, with a voice whose
  `localService` is true. A voice the browser would fetch from the network is never used, and with
  no local voice there is no button.
- **The assistant proposes; the person approves.** A new tool, `propose_actions`, turns a request
  into a plan of steps. The step kinds:
  - submit or move a task;
  - log time;
  - create a task;
  - schedule a meeting;
  - send a form.
- **How a plan is resolved, kept and shown.**
  - Each step is resolved with the person's own reads. A code or a title becomes an id only if they
    may see the record, and the model never supplies an id that is used as it is.
  - A title is matched word by word, in one written form of Persian (no ٔ, no zero-width joiner,
    Persian ی and ک). The match is made in the project named, or else among the person's own tasks.
  - A reference that does not resolve falls back on the person's own words this turn. The local
    model was seen to make a task code up; the step then shows the task found, by code and title.
  - The plan is kept (`ai_plans`) and audited (`AI_PLAN_PROPOSED`). Nothing else is written.
  - The card shows each step in words and, opened, the exact request.
  - A step the API is certain to refuse says why beforehand and cannot be ticked. An example is a
    task without its source document (Doc_H §6).
- **What runs is what was ticked.**
  - `POST /ai/plans/:id/execute {steps}` runs those steps, in order, through the ordinary routes
    with the person's own token. Every permission, guard, SLA and audit of those routes applies.
  - The rest are declined, and the outcome of each step is kept and audited (`AI_PLAN_EXECUTED`,
    or `AI_PLAN_DECLINED` for "none").
  - Only the plan's owner may read, run or decline it; anyone else gets `404`.
  - A decided plan is not run again (`409 PLAN_DECIDED`). After 30 minutes it is stale
    (`409 PLAN_EXPIRED`), since what it read may have moved.

**Rationale.**

- The owner asked to say what was done and have it recorded.
- The fix prompt asks that nothing runs without an explicit click, and that the person sees
  exactly what will be written.
- Running each step through the public routes, rather than writing from the agent, keeps one path
  for every write. The state machine stays the only writer of state, and Doc_H's guards answer the
  assistant exactly as they answer the page.

**Limits.**

- Whisper's Persian is good, not perfect: names and codes come back as heard. That is why the text
  is shown, not sent.
- Assigning a task is not proposed; it needs a person chosen on the page.
- **What was run end to end, on the sweep stack:**
  - in headless Chromium, a Web Audio stream recorded by the browser's own MediaRecorder (macOS gives
    a headless browser no audio source);
  - the audio sent through the route to a stand-in speech server;
  - the text sent to the real local model (qwen3:14b), which proposed submitting the task and
    logging three hours;
  - both steps approved and run: the task submitted, the time entered.
- **What was not run:** the Speaches image and its model fetch. They were configured and tested for
  shape (`059`) only, since there was no Docker daemon on this machine.

## ADR-086 — Team chat, and oversight that everyone is told of

**Decision.** (Audit F-5.)

- **Three kinds of conversation.**
  - **Direct:** one per pair, keyed by the two ids.
  - **Group:** private; its owner adds people.
  - **Channel:** any colleague may find and join it; managers make them (`chat.channel.create`).
- **Members alone read a conversation.** To anyone else it does not exist (404), as another
  organisation's record would not.
- **Messages are records.**
  - An edit keeps what the message said before.
  - A removal hides the message and keeps it.
  - A record's code in a message links to the record, resolved through the search as the reader,
    so it is a link only for someone who may open the record.
- **Files are documents.** They go through the same upload route and checks, linked to the
  conversation. They are served only by the chat, to members, and the documents routes treat them
  as not there.
- **Live delivery** is the existing bus. A trigger on `chat_messages` announces that a message
  exists — never its text — and each stream passes it only to members (a one-minute membership
  cache, forgotten when membership changes).
- **Notices follow each member's choice** (every message, mentions only, none, or muted). One notice
  per conversation until it is read; a mention always gets its own. A notice names the writer and
  the conversation, not the words, because push and the messenger leave the installation.
- **Oversight: who may look.**
  - `chat.oversight` is held by no role by default; the full-access roles hold everything but it.
  - Only a `SUPER_ADMIN`, in their own right, may add it to a role or give a role that holds it.
  - It is never delegated and never put on an API key.
- **Oversight: what a look leaves behind.**
  - Listing conversations records a row. Reading one needs a reason (10 characters or more), and
    records the reviewer, the conversation, the time and the reason, in the same transaction as
    the read.
  - A trigger refuses to update or delete any `CHAT_OVERSIGHT_*` audit row, and to truncate the
    table while one exists.
- **Disclosure.** The owner confirmed the wording on 2026-10-14. It stands on the chat page, in the
  guide, and under the organisation's rules as the usage policy.

**Rationale.**

- The fix prompt asks for chat with oversight that is disclosed and audited, never covert.
- Making oversight nobody's by default, and its grant one person's, keeps it a deliberate act.
  Recording every look in a place the application cannot erase keeps it accountable.

**Limits.**

- A database superuser can disable a trigger. The protection is against the application and its
  administrators, not against whoever owns the database.
- Members are not told when their conversation was reviewed. The notice says reviews may happen
  and are recorded; the audit trail says when.
- There is no end-to-end encryption: the organisation's server reads what it stores. That is what
  makes oversight possible, and the notice says so.

## ADR-087 — A profile photo is re-encoded, kept as a document, and shown from a signed address

**Decision.** (Audit F-6.)

- **The photo is made anew.** sharp decodes the upload (refusing more than 40 megapixels before
  decoding), turns it upright from its EXIF orientation, cuts it to 512 × 512 around what draws the
  eye, and writes a WebP. Nothing of the original's metadata survives, and the original is not kept.
- **It is a document,** so storage, quota, backup and retention treat it like any file.
  `users.avatarDocumentId` points at it. It is left out of the organisation's file list, and a
  replaced photo is deleted.
- **It is shown from a signed address.** A plain `<img>` cannot carry the session, so the API
  returns `avatarUrl`. That is an HMAC-signed link valid until the end of the next day (UTC): the
  same all day, so the browser caches it. Only a current photo is served, and only as `image/webp`.
- **The words are the person's:** up to 500 characters, how the name is said, twenty skills, five
  https links. Colleagues see them, links opening apart with `rel="noopener noreferrer nofollow ugc"`.
  The database holds the limits as well.

**Rationale.**

- Phone photos carry the place they were taken. Re-encoding is the one way to be sure none of it is
  kept, and serving only bytes the server wrote removes the image-as-attack surface.
- A signed day-long link lets every list show photos without a request per face through the API.

**Limits.**

- A signed link works for whoever has it, until it lapses — at most two days. The photo is no more
  private than that, which matches who sees it: every colleague.
- The test clone copies `users` and `documents`, which now point at each other. It copies the photo
  link empty and fills it in afterwards (`tests/db-isolation.ts`).

## ADR-088 — Offline: an encrypted copy to read, a queue of four writes, and keys the server honours

**Decision.** (Audit F-7.)

- **Reading.** Pages used in the field read through `cachedGet`. It returns the server's answer and
  keeps it, or, when the server does not answer, the kept copy marked with when it was kept.
  - Covered: My Work, the person's tasks, the tasks and projects they open, the form catalogue, and
    the person themselves.
  - A refusal is the server's answer and is never replaced by the copy.
- **Encryption.** The copy is AES-GCM, under a key `/auth/me` gives each sign-in (HMAC of its session
  family; never stored on the server). The key is held in IndexedDB as a non-exportable `CryptoKey`.
  - A new sign-in drops the old copy rather than reading it.
  - Signing out, or the server ending the session, wipes it.
  - An offline start opens from the copy of the last sign-in, with a banner.
- **Writing.** The outbox, built for forms (roadmap #19), now holds four kinds: a form, time on a
  task, a note on a task, and handing a task in.
  - Each is the exact request it will make, under a key generated on the device, and belongs to the
    person who made it; a device sends a queue only with its owner's session.
  - `sendOrQueue` does it at once when the server answers, and queues it under the same key when it
    does not.
- **Exactly once.** Four routes honour `Idempotency-Key`.
  - The first successful answer is kept for a week and returned to the same request.
  - The key is refused on a different request, and let go on a refusal so a fix can use it.
- **Conflicts.** A replayed item refused because the record moved — 409, 422 or 404 — is kept as
  a conflict, in the server's words. The person chooses: open the record, send again, or drop it.
- **Not offline:** approvals, QC verdicts, accepting, starting or assigning work, finance, chat, the
  assistant and administration.
- **Notes on tasks** (`comments`, which had a table and no routes) are added, since the field needs
  them and the queue carries them.

**Rationale.**

- People work on sets and at clients' offices with poor signal. Reading what one is doing, and
  recording what one did, are what must not stop.
- Deciding for others on stale data is what must not happen offline.

**Limits.**

- The queue itself is not encrypted, so that work survives a session that lapsed while away. It is
  per person and removed at sign-out, after a warning.
- An answer lost after the server kept it is replayed for seven days. A device offline longer than
  that, with an item sent but unanswered, may send it once more.
- A dead first attempt is taken over after a minute. A process that dies between doing the work and
  recording the answer can let one repeat through; the window is that minute.

## ADR-089 — The PWA is the client on every platform; no desktop wrapper

**Decision.** (Audit F-8.)

- **One installable web app** serves Android, iOS and iPadOS, Windows, macOS and Linux: `manifest.webmanifest` for the whole app,
  `manifest-m.webmanifest` for the phone app at `/m` (UI-1).
- **An Install page** (`/install`, linked from the menu under one's name) gives each device's steps.
  Where Chrome, Edge or Android offer the install prompt, it is kept at start-up and offered as one
  click.
- **No Tauri, Electron or other wrapper.** The fix prompt allows one "only if it adds real value
  (system-tray notifications, auto-start)". Weighed against what the PWA already does:
  - **Notices** reach the system tray or lock screen through Web Push on every platform (roadmap
    #49), on iOS too since 16.4 for an installed app.
  - **Auto-start:** Edge starts an installed web app at sign-in (edge://apps). A work app people
    open in the morning does not need more.
  - **Offline:** the service worker and the encrypted copy (ADR-088) cover it.
- **What a wrapper would cost:** signing and notarisation certificates for Windows and macOS, an
  update channel to run, a second build and test matrix, and a native shell to keep patched. All of
  it for no capability the people using Hivamis lack today.
- **The server** installs on Ubuntu 22.04/24.04 and Debian 12. `hivamis prereqs` brings Docker from
  Docker's repository, and CI installs end to end on all three.

**Revisit if** the organisation needs something only a native shell gives: global keyboard shortcuts,
files watched on disk, a background service on iOS, or an app that must be distributed through a
store or MDM. That would be Tauri, with no Node in the renderer, signed builds documented, and a
new ADR.

## ADR-090 — Telegram joins Hivamis: one identity, one bot

**Decision.** (Audit F-9, Option A, step 1 of 4.) The meeting platform comes into Hivamis rather
than being bridged to it (docs/telegram-integration.md). This first step settles who a Telegram
account is and how the one bot hears it.

- **A Telegram account is a `UserIdentity`** (`provider = 'telegram'`, `subject` = the Telegram user
  id). It is recorded only when its owner links the messenger from a **private** chat with the code
  they asked for in a signed-in session. A group chat still receives notices but signs nobody in.
  - No email or name is ever matched (finding 2).
  - A Telegram account already someone else's is refused.
  - Linking another account replaces the first. Disconnecting the chat removes the identity, in the
    same transaction and the same audit row.
- **The Mini App signs in** at `POST /auth/telegram/webapp` with its `initData`.
  - The HMAC is checked with the bot token from the environment.
  - A launch is taken for **one hour**, not the day Telegram suggests, because the signature has no
    nonce. It is also taken **once**: its hash is kept as a spent `LoginTicket`, so a copy is refused
    and logged as `LOGIN_FAILED telegram-replayed` (finding 4).
  - Forged payloads slow the network; replays slow the Telegram account.
  - An unlinked account is told how to link, and nothing else. The session is the ordinary one
    (`issueSession`, method `telegram`).
- **Telegram is not counted as anyone's last way in.** It opens only the Mini App and goes with the
  messenger link, so the rule "one way in always remains" counts a password, a mobile and Google.
- **The bot can poll** (`MESSENGER_TRANSPORT=polling`) where no webhook can reach the server.
  - A lease row names the one process that reads, since Telegram allows one reader.
  - The offset is kept, so a restart neither drops nor repeats an update.
  - Liveness is when a poll last *completed*, which is the platform's lesson. Each request has its
    own deadline, and the loop restarts with growing pauses.

**Rejected.** Matching the platform's users by email (finding 2), and trusting a launch for 24
hours. Also rejected: a separate sign-in table for Telegram, since `UserIdentity` already holds
external accounts with their audit and removal.

**Next.** Step 2 brings the booking domain (resources, bookings, exclusion constraints, the workflow
with named guards, permissions). Step 3 is the Mini App against Hivamis's API; step 4 the admin pages.

## ADR-091 — Bookings are a Hivamis workflow, and the database refuses a clash

**Decision.** (Audit F-9, Option A, step 2 of 4.) The meeting platform's booking domain becomes a
Hivamis module.

- **Tables.** Locations, bookable resources (room, equipment, parking, vehicle, other), bookings,
  participants, requested resources, guests, catering options and orders, and holds. Every one carries
  `organizationId`, and every value it can take is a CHECK constraint.
- **Holds are the truth for clashes.** A confirmed booking writes `resource_holds` and `person_holds`.
  Their `period` is a generated `tsrange` over the two instants, half-open, so a meeting ending at
  10:00 does not clash with one starting then. Two exclusion constraints (btree_gist) refuse an
  overlapping hold of one room, piece of equipment, vehicle or person, whatever wrote it.
- **Parking is shared** up to a capacity, which no exclusion constraint expresses. It is counted at
  the busiest instant of the window, under transaction-scoped advisory locks taken in a fixed order.
  Under the same locks the availability check runs again, so a lost race is named rather than raw.
- **The workflow** (`booking`, the 15th machine) moves `DRAFT → PENDING_APPROVAL → APPROVED →
  CONFIRMED → COMPLETED`. It also has changes requested, rejection, rescheduling (back to approval,
  holds released) and cancellation. Every move goes through `transition()` with named guards:
  `organizerOnly`, `organizerOrOverseer`, `inFuture`, `approverAssigned`, `assignedApprover` (the
  named approver or their delegate), `newTimeGiven`, `noConflict` (details list each clash) and
  `hasEnded`. A refusal answers 422 with `details.rule`.
- **Approval clock.** Submitting starts `SLA_BOOKING_APPROVAL`, four working hours.
- **The approver is named on the booking.** By default it is the organiser's unit manager, when that
  manager's own roles grant `meeting.approve`. It is never the organiser; the database also refuses
  that.
- **One meeting.** Confirming makes the Hivamis `Meeting` (MTG-…), or brings an existing one in step,
  with an audit row in the same transaction. Cancelling removes a meeting that was never minuted, with
  its `DELETE` audit row. A minuted meeting stays.
- **Reading (finding 3).** A booking is read by its organiser, its approver or the approver's
  stand-in, its participants, and holders of `meeting.view_all`. To anyone else, `/bookings/:id` and
  the workflow's history, preflight and moves answer 404. A clash names another booking's code only to
  someone who may read it.
- **The bot (finding 1).** An approval request reaches the approver's messenger with «تأیید / رد».
  An approved booking reaches its organiser with «قطعی کن». Each button is a single-use action
  token for one person and one move, and pressing it runs `transition()` as that person with their
  permissions of now.
- **Permissions.** `meeting.book` (everyone), `meeting.approve` (the managers), `meeting.view_all`,
  `resource.manage` and `reception.checkin` (full access; the administrator grants them to a role).

**Not yet.** The Mini App (step 3); the admin pages for rooms, catering, reception and analytics
(step 4). Until then rooms and catering are managed through the API. Recurring bookings, templates,
external calendars and the waitlist are not ported: none is used by the people who book today.

## ADR-092 — The Telegram Mini App is Hivamis's own page, signed in by what Telegram hands it

**Decision.** (Audit F-9, Option A, step 3 of 4.)

- **One app, one address.** The Mini App is `/tg` in the Hivamis web app, not a separate build. Its
  bookings are the same pages, rules and buttons as in the browser (`BookingPage`, `BookingEditor`),
  in a narrow frame without the sidebar, in the person's own language from the catalogues.
- **Sign-in.** Telegram puts the signed launch data in the address fragment (`#tgWebAppData=…`),
  which never reaches a server.
  - The page reads it once and removes it from the address at once, so it never stays in history, a
    screenshot or a shared link.
  - It trades the data at `POST /auth/telegram/webapp` (ADR-090) for the ordinary session.
  - A second use of the same data is refused, and an unlinked account is told how to link.
- **No Telegram script.** The page's policy allows only its own scripts (`script-src 'self'`). The
  fragment carries all the page needs, and "ready" and "expand" go through the webview's own bridge
  where there is one.
- **Not inside Telegram Web.** Telegram's phone and desktop apps open the page in a webview of its
  own. Telegram Web would frame it, and the policy keeps `frame-ancestors 'none'` against
  clickjacking. Allowing one outside origin to frame every page of Hivamis is not worth one client
  of three.
- **The bot opens it.**
  - A linked person's replies from the bot carry a «رزرو جلسه و کارهای من» button that opens the
    app.
  - **ثبت دکمهٔ برنامه در ربات** (administration) sets the bot's menu button (`setChatMenuButton`),
    with an audit row.
  - Telegram opens a Mini App only from https: without an https `PUBLIC_APP_URL`, the action says so
    rather than setting a dead button.

**Found on the way.** Fastify's own refusals of a malformed request (an empty or broken JSON body, an
unknown content type, a body too large) were answered 500 and logged as faults. They now answer 400,
415 or 413.


## ADR-093 — The meeting platform's admin panel becomes Hivamis pages, and it retires

**Decision.** (Audit F-9, Option A, step 4 of 4.) The meeting platform's separate admin panel is
not ported as an app. Its work becomes three Hivamis pages, in both languages, each behind its own
permission:

- **مدیریت رزرو** (`/bookings/admin`, `resource.manage`):
  - rooms, equipment, parking and vehicles, with seats or spaces, floor, location and a room's
    features;
  - places;
  - catering options with their unit price.
  - Things are deactivated, never deleted: a booking that used one still names it.
- **The report**, on the same page, also for `meeting.view_all`. It shows bookings by how they
  ended; each room's booked hours against its working hours (the organisation's working days and
  hours, less holidays); the hours meetings start in; and catering ordered with its cost. It counts
  holds, not requests: what the rooms actually held.
- **پذیرش** (`/reception`, `reception.checkin`): the day's confirmed meetings with outside guests.
  - Reception checks each guest in and out, once each, with an audit row in the same transaction.
  - Checking a guest in tells the organiser at once: in the app, on the phone and in the messenger.
  - The desk sees names, companies, rooms and times, not a meeting's description or catering.
  - A guest of a booking not yet confirmed is not expected, and cannot be checked in.

With this, Option A is complete. The four findings are closed by construction, and the meeting
platform's API, bot and admin panel can be switched off once its people have linked Telegram here.
Its data is not migrated automatically: a booking made there is booked here again, or entered by
the office. A migration script would have to map its people by email, which finding 2 forbids
without each person's proof.

## ADR-094 — The owner's logo, traced once and drawn everywhere from one source

**Decision.** (2026-10-16.) The owner gave the Hiva logo, light and dark: the mark (rings wound by a
key) and the wordmark «Hiva» over «Branding|Creativity».

- **Traced, not embedded.** `apps/api/scripts/brand-trace.mjs` traces the artwork into paths.
  - It uses marching squares on the anti-aliased image, so edges fall between pixels.
  - Each contour is simplified, then drawn as smooth curves through midpoints, except at real
    corners. Smoothing a letter's joint rounded it into a blob.
  - Blurring first to calm compression noise cost the thin inner rings, so the trace takes the image
    as it is.
  - The paths live in `packages/contracts/src/brand.ts`, about 30 KB. The app (`HivaLogo`), the PDFs
    and the icon script draw from that one source.
  - The trace is reproducible from `docs/brand/hiva-logo-light.webp`.
- **No font for the logo.** Its monospaced type is part of the drawing. Shipping the face would add
  a font file and a licence question, for six letters. The interface keeps Ray, the organisation's
  licensed face, which also sets Persian.
- **Ink colour.** The logo takes the text colour: black on the light canvas, white on the dark, as
  the two artworks show. It is never mirrored for right-to-left.
- **The logo itself, even in the tab.** At a browser tab's size the thin rings blur into grey, so
  the tab's icon (`hiva-icon-small.svg`) sets the same traced mark larger on its tile, with its
  lines a little heavier. A simplified three-ring drawing was tried first; the owner asked for the
  logo itself on the app's icon. Both icon sources are generated from the mark by `pnpm icons`.
- **New names for new icons.** Browsers and installed apps keep an icon by its address, so the
  icons are `hiva-…` files: the old addresses would have kept the old «H» tile on screens that had
  it.
- **Mail gets a PNG.** Mail clients show no SVG, so mails carry `public/brand/hiva-logo-email.png`
  from the installation's address, with alt text. The PDFs carry the vector logo, which prints sharp.

**Rejected.**
- Embedding the raster artwork: blurry when scaled, and unusable in the dark theme.
- Redrawing the logo by hand: a likeness, not the owner's logo.

## ADR-095 — Units the organisation runs: named, managed and divided into teams

**Decision.** (List 3, item 6: "editable roles and units, e.g. split Creative". Roles were F-3,
ADR-084.)

- **The ten units stay.** Doc_H's process is written against them: work orders go to a unit, unit QC
  is a unit manager's, revenue and capacity are read per unit. A unit an organisation made from
  nothing would sit outside every rule. So units are renamed and managed, not added.
- **Names.** `PATCH /departments/:code` takes Persian and English names and sets `namesOwned`.
  Reference sync then leaves them alone; before, every upgrade wrote the code's names back. `null`
  returns the code's names.
- **Manager.** The same call chooses the manager, who must be one of the unit's active people. Every
  notice and default approver that reads a unit's manager follows.
- **Teams are the split.** A `Team` sits in one unit, with a lead from it, a colour and an archive
  date. `users.teamId` puts a person in one team of their own unit.
  - The API checks the team, and a trigger (`hiva_team_in_unit`, resolved through the table's own
    schema) refuses any other.
  - Moving a person to another unit leaves the old team behind.
  - Winding a team up releases its members, in the same transaction and audit row; the team stays.
- **Shown where people are.** The people directory and person pages show the team beside the unit,
  and the user editor offers the unit's teams.

**Rejected.** Custom units: they need every guard, notice and report to learn units it does not know.
Teams give the split the owner described, inside the rules.

## ADR-096 — The refresh cookie is Secure exactly when the page came over https

**Decision.** (The owner's report, 2026-10-23: "the language button sends me to the sign-in page".)

- **What happened.** The refresh token's cookie was `Secure` whenever `NODE_ENV=production`, and the
  images always run in production. The owner's server was reached at `http://its-address`. A browser
  drops a Secure cookie that arrives over plain http, so the session never outlived the page. Every
  reload signed the person out; the language switch reloads.
- **The cookie follows the request.** `Secure` is set when the request is https. Behind nginx that is
  `X-Forwarded-Proto`, which nginx sets itself (a client's own header is replaced) and `TRUST_PROXY`
  lets the API read. The Google sign-in's nonce cookie follows the same rule.
- **Still recommended: https.** Over plain http the password and the session travel in the clear, and
  browsers withhold service workers and push. `install --domain` and a certificate in front remain
  the way to run it (docs/operations.md).

**Rejected.** Keeping NODE_ENV as the switch and telling owners to use https: a server reached once
over http kept signing everyone out with no sign of why.

## ADR-097 — The assistant's model: a mixture of experts, read in full, on the GPU when there is one

**Decision.** (The owner's report, 2026-10-23: qwen3:14b "very slow, and runs no functions"; the
server has an NVIDIA GPU of 24 GB or more.)

- **qwen3:30b where it fits.** It is a mixture of experts: 30B parameters with about 3B at work for
  each word. It is both stronger than the dense 14b and several times faster.
  - On a GPU: from 20 GB (about 19 GB of weights).
  - On a CPU: from 32 GB of memory.
  - Below that: qwen3:14b (GPU from 10 GB), qwen3:8b, qwen3:4b.
- **The model reads everything it is given.** `num_ctx` was 8192. The prompt, the tools, a page's forms
  and five rounds of tool answers ran past it, and Ollama cut from the front, where the tools are; the
  model then had no functions to call. It is now `OLLAMA_NUM_CTX`: 32768 for 30b, 16384 otherwise
  (8192 below 12 GB).
- **The GPU is used, not assumed.** Docker reaches an NVIDIA card only through NVIDIA's container
  toolkit, which nothing installed.
  - `hivamis prereqs` installs the toolkit and configures Docker when the driver is present.
  - When there is a card but no driver, it says so and how to fix it.
  - `install` and `model auto` refuse the GPU profile while Docker cannot reach the card.
  - `hivamis model` shows where the model sits now ("100% GPU" or "100% CPU").
- **`hivamis model auto`.** It chooses again for the machine as it is now and switches: the profile,
  the model, the context, the fetch, the API's restart.

**Rejected.**
- A dense 32b on 24 GB: it fits only with a short context, and is slower for the same answers.
- A cloud model: the organisation's records stay on its own machine (Hivamis task 5).

## ADR-098 — The system administrator above every role: each person's permissions, and removing people

**Decision.** (The owner's report, 2026-10-23: the administrator defines users with a user name and a
password, gives them roles, controls each one's access, and deletes and edits users and roles.)

- **A person's own permissions.** `user_permission_overrides` holds a permission given to one person
  (`grant`) or withheld from them (`deny`). What a person may do is their roles' permissions, plus
  their grants, less their denials. This is computed in one place (`auth/overrides.ts`) and used
  wherever one person's permissions are read: the token, delegations, e-signature, approvals, API
  keys, webhooks, booking approvers.
  - A change raises the person's `authVersion`. Their token is refused at its next use and the app
    takes a fresh one, so the change applies at once without signing them out.
  - The system administrator is not narrowed.
  - Oversight of conversations is given only by the system administrator, as for a role (F-5).
- **The system administrator's role and account are a system administrator's.** Only one gives or
  takes `SUPER_ADMIN`, or changes, deactivates or removes a system administrator's account; the
  managing director included. The organisation always keeps one active system administrator.
- **The administrator sets passwords.** A new person is made with a user name (their email) and a
  password. They choose their own at the first sign-in unless the administrator says the given one
  stays. `POST /users/:id/password` sets another and ends their sessions. The user name can be changed.
- **Removing a person (the owner's answer).**
  - With history, they are removed: marked deleted, no sign-in, gone from every list and picker. Their
    address and mobile are freed and their name stays where the history names them. History is any
    row that points at them, read from the schema: a task, a document, an approval, an audit row
    (their own sign-ins included).
  - With no history (made and never used), they are deleted outright.
  - Their own state goes either way: sessions, roles, links, sign-in methods, private assistant
    conversations.
- **Roles.** An organisation's own roles are renamed, recoloured and deleted (F-3). Doc_H's built-in
  roles are renamed and re-granted but not deleted: the workflows refer to them by name.

## ADR-099 — The system administrator works in anyone's account, openly

**Decision.** (The owner's report, 2026-10-23: the administrator sees and edits everything of
everyone's, and can do it in their place, above the managing director and the deputy.)

- **The permissions were already there.** The system administrator holds every permission but
  oversight, which they grant. What they lacked was the person's place: about fifty checks across the
  code ask who is acting (the assignee submits, the approver approves).
- **So the administrator enters the account.**
  - `POST /users/:id/act-as` with a reason opens a session in the person's account. It lasts thirty
    minutes, its token is never refreshed, and it is tied to the administrator, who must still stand.
  - The screen says whose account it is, and that everything is recorded under the administrator's
    name, for the whole time, with the way back.
  - The person is told, with the reason.
  - Every audit row written under that session carries `impersonatorId`, from the request's context,
    so no caller can leave it out. Record history reads "… done by the system administrator, X".
- **What stays the person's.** Their password, mobile, sign-ins and sessions, the browsers and
  messenger that reach them, a delegation or a signature in their name, and their private
  conversations, with colleagues and with the assistant. Conversations remain under oversight with a
  recorded reason (F-5). Nothing of the account is kept offline on the administrator's device.
- **Never covert.** A system administrator cannot enter another's account, and the history keeps every
  entry and exit.

**Rejected.**
- An exception for the administrator in every check: about fifty edits, each one a way for a rule
  to be skipped unseen.
- Acting without telling the person: the owner's requirements say no covert access.

## ADR-100 — A clean start for an organisation, the history kept

**Decision.** (The owner's report, 2026-10-23: every user and every record but the system
administrator is deleted; the owner's answer: the history stays.)

- **`hivamis reset --admin EMAIL`** runs on the server. In order, it:
  1. says what it will delete;
  2. asks for `RESET`;
  3. asks twice for the administrator's new password, unseen;
  4. backs up the database and files;
  5. runs `org:reset`.

  The password reaches the API on standard input, never on a command line.
- **What stays.**
  - What the organisation is: units, roles and grants, positions, teams, forms and routing, rules,
    SLA, calendars, tax and accounting settings, rooms and resources, guide videos, keys.
  - The history: the audit trail, the workflow's transitions, security alerts, and the numbering
    counters, so no new record takes a code the history gives another.
- **What goes.** Every other record of the organisation, children before parents. The order is found by
  trying, each try in its own savepoint, so a schema change does not need a list kept by hand. The
  documents' files go after the commit.
- **The people** are removed as ADR-098 removes one, and the administrator kept signs in afresh.

**Rejected.** A new installation: it would lose the history the owner asked to keep, and the settings.

## ADR-101 — Every pending form waits for the system administrator, and every queue is theirs to read

**Decision.** (The owner, after the first round: "I still do not see every part of every user, and
cannot edit, approve or reject — I want full authority.")

- **Why nothing waited for them.** The approval inbox, and the forms in "my work", were the forms
  whose current stage named one of the reader's roles. No stage names the system administrator, so
  their inbox was always empty. A stage Doc_H declares (roadmap #18) also refused the executives'
  stand-in, the system administrator included.
- **Every pending form waits for them.** For the system administrator — in their own right, never
  through a delegation, never while working in someone else's account — the inbox and their queue
  hold every form pending anywhere in the organisation. The forms page has an "all forms" tab for
  them, with a decision offered on any pending form.
- **Any decision is theirs.**
  - They approve, reject or return any form, at any stage, a declared one included, and their own.
  - Their approval closes the stage whatever its quorum.
  - The audit row says `asSystemAdministrator`, with the roles the stage asked for (`inPlaceOf`).
  - The same holds for a price they set themselves, and for a reviewer's note they delete.
- **Anyone's queue.** `GET /me/work?for=<person>` gives the system administrator that person's queue,
  as the person sees it: tasks, orders, reviews and forms. What can be done from it stays the
  administrator's own to decide, and is recorded under their name. A person's page links to it.
  Unit QC in the administrator's own queue covers every unit.

**Unchanged.** Private conversations stay under oversight with a recorded reason (F-5). A legal
signature stays the signer's. Working in an account (ADR-099) remains the way to do what only
that person's place allows.

## ADR-102 — The assistant: read once, checked before it is shown, and "yes" is a yes

**Decision.** (The owner's report, after the first round: "still very slow, and the functions do not
work — it asked me something I could not answer, and I could not tick what it asked me to choose.")

- **What happened.** The person asked for a new project, and no step makes one.
  - qwen3:8b proposed a task named «ایجاد پروژه جدید» with a source type of "manual" and a deadline in
    2023. The person approved it, and it failed.
  - They typed «بساز». The model, asked again, proposed another task in a project that does not exist.
    Its checkbox was disabled with a reason in small print.
  - An earlier question had a blank answer.
- **Read once.** The model server keeps a prompt it has read and re-reads it only from the first
  changed token. It read 5,200 tokens in 28 s on the owner's Mac, and 0.3 s the second time. The rules
  and the tools now lead every request word for word: the data tag's name is no longer in them, and
  the user, the date and the page come with the question, in a `<context>` block. Measured on the Mac
  with qwen3:8b: a follow-up in 6–9 s instead of about 20.
- **Checked before it is shown.** A step is checked as its page would check it:
  - a source type outside Doc_H §6's six (common names are mapped to them);
  - a deadline in the past;
  - hours for a day to come;
  - a meeting gone by.

  The problem goes back to the model, which is told to fix the step and propose again, or to ask the
  person. The context carries today as YYYY-MM-DD.
- **Projects, clients, leads.** A request to make one is recognised. A proposal in its place becomes the
  form it is made through (B14_PROJECT_DEFINITION, A03_CUSTOMER_INFO, A01_LEAD), an answer without it
  gets the form, and the turn ends there. A model that offers the form itself keeps its prefill.
- **"Yes" is a yes.** A short agreement («بله»، «بساز»، yes, do it) runs the ready steps of the
  conversation's waiting proposal at once, as the card's button would — the model is not asked
  again. The card then shows what became of each step.
- **What is true.** A turn whose proposal is fully ready ends with "nothing has been done yet: tick
  and press, or say yes", not the model's own words (it had said «✅ ثبت شد»). A blank answer is asked
  for once more, then admitted. A follow-up question carries what the tools found last turn, fenced
  as data.
- **The card.** A step that cannot run says «انجام‌شدنی نیست: …». A proposal with nothing runnable
  says so and shows no button that would do nothing.

**The model.** These measures hold whatever the model. On the owner's Mac, qwen3:8b is what fits:
qwen3:14b took 90–120 s with 8b beside it. On the server's 24 GB GPU, qwen3:30b (ADR-097) is both
stronger and faster.


## ADR-103 — Venues, deployment projects and rentals

**Context.** The owner's document «دیتابیس» asks for three things in one module: a database of the
places a counter or a stand can go (malls, metro stations, amusement parks…), the projects placed in
them — negotiation, contract approval, installation, promoters — and the rentals: rent, service charge,
deposit, penalties, reminders, settlement and the deposit back, with SMS to the venues, Excel in and
out, reports, and lists the organisation edits itself.

**Decision.**

- **A deployment project is its own record (`site_projects`), not the client project.** A Hivamis
  project is a client engagement under Doc_H — brief, proposal, authorisation. A placement is one venue
  deal with its own lifecycle and money. A campaign in five malls is five deployment projects, each
  pointing at the client project and the client (the employer whose approval is recorded). Reusing
  `projects` would have put rent and deposits under Doc_H's guards, and Doc_H's guards under a mall's
  lease.
- **The lifecycle is a workflow like every other (`siteProject`, 13 states, 16 transitions).** States
  move only through the engine: audited, in `state_transitions`, extensible by the organisation's own
  rules, and passable only by a governed waiver. Its guards say what each step needs — agreed terms
  before a contract, a contract with its file (where the cooperation model is written) approved by
  someone other than its writer, an installation date, photo and rental schedule before going live,
  nothing open before closing. The contract's decision and the project's move happen in one
  transaction.
- **Money is a ledger.** Obligations (what is owed: a month's rent, a month's service charge, the
  deposit, a penalty…), payments (never edited — reversed with a reason), allocations (which payment
  or deposit deduction settled what), and the deposit's own entries (deductions, approved by someone
  other than their recorder; refunds, from a payment back). An obligation's `settledAmount` is kept in
  the same transaction as its allocations and the database refuses one settled beyond its amount.
  Every write locks the project's row; a payment carries the client's key and is recorded once
  however often it is sent. All arithmetic is decimal; currencies are reported side by side, never
  added together.
- **The schedule is built, previewed, and rebuilt safely.** Periods are Persian months from the
  contract's start. A part-month is prorated by days or charged whole, as the organisation chooses.
  Each item has a key, so a rebuild adds what is missing, corrects unpaid items and voids unpaid ones
  the contract no longer covers — and leaves anything paid alone, saying so.
- **Reminders are rows.** The daily run (`sites:remind`, 08:30) finds what is due before, after, or
  waiting, at the organisation's intervals; a missed day is caught up once, at the nearest interval.
  Each reminder is a row with a unique key, written before it is sent, so no run sends one twice.
- **SMS goes through the installation's provider** (`SMS_MODE`), extended with free text
  (`SMS_SENDER`). SENT means the provider took a message; DELIVERED only what Kavenegar later reports.
  The sandbox says it sent nothing. Failures are retried by `sites:messages`.
- **The organisation's lists are rows (`site_options`)**, retired rather than deleted, with what a rule
  needs in their `meta`; its rules are one validated settings row (`site_settings`).
- **Excel** uses `exceljs` (the repository had no spreadsheet library): templates with a guide sheet,
  imports checked row by row before anything is written and committed in one transaction, exports
  streamed with formula-looking text written as text.
- **Permissions.** Twelve new ones (`venue.*`, `site.*`, `rental.*`). Operations finds, negotiates and
  installs; Finance records and pays; Legal approves contracts; Finance's manager approves deductions;
  Operations' manager closes projects and configures the module. Full-access roles hold them all but
  are not reminded of every rent unless given it in their own right. A venue's photos and a project's
  files are read with the module's permission, and receipts with `rental.read`.

**Consequences.** 20 tables, 23 checks of their own besides the state check. An organisation whose
administrator already edited a role's permissions keeps that role as edited: the new permissions are
granted there by hand. Rental payments are the module's ledger; they do not flow into the accounting
export or the project's revenue figures yet.


## ADR-104 — The system administrator above the process

**Context.** The owner (2026-10-28): "As system administrator I must be able to step into everything, without
any rule — make a project without the steps before it, and do every task on its own, past any process."
ADR-101 had made every approval theirs; the process's rules still held them like everyone else.

**Decision.** The system administrator in their own right (SUPER_ADMIN, never through a delegation, never
while acting in someone else's account — `isSystemAdmin`) goes past the process:

- **The workflow engine** runs every guard as before; when one says no to them, the move goes on, and the
  audit row of the move lists every rule it passed (`overriddenBySystemAdministrator`). A mandatory reason
  is optional for them; waivers are not spent on their moves.
- **Any state directly** — `POST /workflow/:entity/:id/force` (`forceState`): any state of the entity's
  workflow, no transition looked for, no guard asked, no effect run. Written as every move is: a state
  transition (`admin_force`) and an audit row (`STATE_FORCED`); a clock left running on a record put into a
  final state is stopped.
- **Any record directly, from anywhere** (the owner, the same day: "in every section I must be able to add,
  from every section") — «افزودن مستقیم» in the «+» menu of the top bar lists every kind the API creates on
  its own (lead to status report, nineteen of them, with venues and deployment projects beside them), and
  every list carries «… تازه» for its own kind. One form (`QuickCreate`) built from each kind's create
  schema in the contracts — the fields, which are required, the choices, the records a field points at —
  so a field added to a schema appears there by itself. It posts to the ordinary create route: a project
  without a brief, a proposal or the B14 form; a task against any project.
- **The rules routes check themselves** — the sale price before the costs (Doc_H §12), an authorisation
  basis without a signed contract or invoice (§13, §G), the commercial impact before the scope verdict (§8),
  and the venues module's process rules (terms locked by a contract, a closed or cancelled project, a
  contract before negotiation, the contract file, a venue with live projects, the schedule's states).

**What still holds.** Data integrity, not process: the ledger's arithmetic (nothing settled beyond its
amount, no more deposit returned than held — the database refuses it too), validation, the organisation's
boundary, and the record itself: nothing they do is unlogged.

## ADR-105 — The server kept its old version, and features stayed hidden

**Context.** The owner (2026-10-28): "Parts of Docker had problems; many sections, like the membership
button, still did not show on the server." Built as the server builds it (`hivamis install` on a clean
checkout), four causes appeared, none of them visible on a developer's machine:

0. **The API never became ready.** The build stage (`node:22-bookworm-slim`) has no OpenSSL, so
   `prisma generate` chose the query engine for OpenSSL 1.1; the runtime stage installs OpenSSL 3, and
   the API could not load that engine — every query failed, `/health/ready` answered 503, and nginx in
   front of it had nothing to pass a request to.
1. **The API's image did not build.** `pnpm-lock.yaml` recorded `exceljs` as `4.4.0` while
   `apps/api/package.json` asked for `^4.4.0`; `pnpm install --frozen-lockfile` refuses that, so every
   `hivamis upgrade` since ADR-103 stopped at the build — and, the build failing, restarted nothing.
   The server kept serving the version before, the venues module and everything after it missing.
2. **Thirty-one settings never reached the API.** `docker-compose.yml` lists the API's environment one
   setting at a time; the bot (`MESSENGER_*`), e-signature (`ESIGN_*`), Moadian, `SMS_SENDER`, searching
   by meaning (`EMBEDDING_*`), push delivery and the retention periods were not in the list, so a value
   in `.env` was dropped on the way in and the feature stayed off.
3. **Joining needed SMS or Google.** `/signup` counted as open only while one of the two was set up; the
   stack starts with both off, so the «درخواست عضویت» link never showed on a server.

**Decision.**

- The build stage installs OpenSSL before generating the client, as the runtime does, and the build
  fails unless an engine for OpenSSL 3 is in the image — a broken API is refused at build, not shipped.
- The lockfile agrees with every `package.json` again, and `077-docker-stack.test.ts` compares their
  specifiers, so the mismatch fails a test before it fails a server's build.
- Every setting of the API's schema is in the compose file, at the code's own default (an optional
  choice at one of its values, never an empty string the API would refuse) — the test lists the
  exceptions: what the image sets itself, and the test stand-ins for Google's addresses.
- `hivamis upgrade` adds to `.env` the settings of `.env.docker.example` it lacks, off or at their
  defaults, and names them; a failed build stops the upgrade with what it means — nothing restarted,
  the version before still serving.
- The builds retry dropped downloads, and take an npm mirror (`NPM_REGISTRY`) and a Debian mirror
  (`DEBIAN_MIRROR`) for a server where the public ones are refused; Docker Hub's mirror stays the
  engine's own setting (docs/operations.md).
- **Joining by email and password.** A request may carry an email and a password of the person's own,
  hashed at once (`signup_requests.passwordHash`). Nothing is proved by it, so the queue marks it
  «تأییدنشده»; on approval the hash becomes the account's password, a typed number is kept unverified,
  and the request forgets the hash either way — a check constraint holds a hash to a pending password
  request. The administrator's switch still closes every way of joining at once.

**Consequences.** What a server runs can be told from what it was meant to run (`status` against
`git log -1`), and a setting written in `.env` does what it says. An organisation with neither SMS nor
Google has a way to ask in, at the price of the administrator's checking who asked.

## ADR-106 — Moving in from Mizito

**Context.** The owner (2026-10-28): "Get access to my browser and bring all the information from Mizito
into this project. Analyse it first, then import it with care. I'll give you the company's sheet too."
Their answers: a file and a server command, tested here first; Mizito's members as accounts that sign in
only once activated; all of the history, archived projects and done tasks included.

**What the sources hold.** Mizito (read through the screens' own calls, in the owner's signed-in
browser, never with a token of its own): 42 members and 29 removed, 184 client files, 208 projects (149
archived), 698 tasks (479 done), 709 task reports and 11 group messages — the reports of archived projects'
groups are shown to nobody, so they stay behind. The sheet: 170 clients by code, 219 projects. The two
disagree in places: Mizito files a client under its code with the name in `short_name`, files ten codes
twice (a second file of another client under the wrong code), and spells a client differently from the
sheet («وزرات ارشاد»).

**Decision.**

- **Two parts.** `onboarding/mizito.ts` reads the export and the sheet into one neutral shape — people,
  clients with contacts, projects, tasks, comments — and says every choice it makes in `notes`;
  `onboarding/migration.ts` writes that shape, whatever its source. `import:mizito` (CLI) and
  `hivamis import-mizito` run it; without `--commit` it writes nothing and reports.
- **The sheet decides codes.** A code goes to the file whose name the sheet gives it; a second file of a
  client is folded into the first, and one under another's code comes in without a code. Names are
  compared with Arabic presentation forms unfolded and diacritics dropped, and forgive a typo: one letter
  apart, two for a long name — never more (`ملی گلد` is not `میگل`).
- **Projects find their clients** from "client | project". A title without one is its client's work
  («دیجی کالا», «سئو سایت هامرز» — the work's leading words set aside) unless it is the agency's own: a
  unit, meetings, the office, its channels and proposals, or anything naming هیوا — those are the agency's
  projects (H1001). A project's client cannot change afterwards, so this is decided before writing. A
  client named only by its projects is created once, its other projects folded in. A sheet row that is
  a Mizito project (same client, the same or contained name) fills it in; any other row is a project of
  its own, known by its code or, without one, by its line.
- **People** get their unit and roles from the job title (a table in `mizito.ts`, then the onboarding's
  own suggestions), never `SUPER_ADMIN`; no password crosses — each signs in from a link the administrator
  issues. Mizito knows the email of 3 of 42: the others get a stand-in at `import.invalid` (RFC 2606), to
  be set before the link is sent. The administrator running the move is linked to their Mizito member by
  email or name, never doubled.
- **Everything on the record.** `import_links` (organisation, source, source id → entity) makes a second
  run make nothing; every person, client, contact, project and task is an audit row under the system
  administrator named by `--as` (the command refuses anyone else); every state is an opening transition
  («ورود از میزیتو»). A comment whose author is unknown is carried by that administrator, signed with the
  name it had. Companies gain `clientCode` (unique in the organisation), `email` and `notes`.
- **Running projects arrive running** with no execution authorization: none is invented. The report
  counts them; each needs its contract or order before the process's next step (rule 13).

**Consequences.** Run on the real export in a clean database: 71 people (29 removed), 189 clients (170
coded), 25 contacts, 409 projects (77 running, 154 closed, 177 draft, 1 on hold), 698 tasks, 720 comments
— 12 seconds, nothing failed, and a second run made nothing. Attachments, and the archived groups'
reports, remain in Mizito.

---

## ADR-107 — Temporary first passwords for the people a move brought in

**Context.** After the move from Mizito (ADR-106) the owner asked for "every user's username and
password". There are none to give: the people brought in have only the activation placeholder, and every
password that exists is an argon2 hash that cannot be read back. Asked, the owner chose temporary
passwords, here and on the server, over the one-time links.

**Decision.** `cli users:passwords` (and `hivamis passwords`) gives a temporary password to everyone
active whose hash is still the placeholder — no one else. Twelve letters from an alphabet without the
look-alikes (0/O, 1/l/I), in three groups, always with the lower case, upper case and digit the policy
asks for. Each is set in its own transaction, only if the placeholder is still there, with
`mustChangePassword`, any open activation link revoked, sessions ended and a `PASSWORD_SET` audit row
under the system administrator named by `--as`. The passwords go to one file, opened new (`wx`, mode
0600) before the first is set and written row by row, so a run that stops has already handed over what it
set. They never reach the output, a log or the database in the clear. On a server the file is made in the
container, copied out with mode 0600, and removed from the container.

**Considered.** Printing the list (it would sit in the terminal's scrollback and any log of it); one
password for everyone (one leak opens every account); the links alone (the owner's first choice, still
there for anyone who prefers them).

**Consequences.** The administrator knows each password until it is changed at the first sign-in, so the
file is handed on in person and deleted. Sign-in is by email, so the 39 people with a stand-in address
sign in with it until the administrator sets their real one.

---

## ADR-108 — What the first Mizito reading left out: labels, phases and deals

**Context.** After the first move (ADR-106) the owner (2026-10-30): "the projects and clients are
incomplete — not analysed or brought in properly". Checked against the sources, the sheet and every task
had come; what had not was what Mizito keeps in labels and in its sales section. A client file's label is
its account manager, not anyone who may edit the file (which the first reading took). A project's label is
its state — 21 «در حال مذاکره», 15 «بلاتکلیف», 2 «رد شده», 9 «فعال», all on archived projects — whether it
is the agency's own, and its account manager. 106 sales deals (value in toman, stage as a probability,
loss reasons and sources as labels) were not read at all. Tasks' phases name their unit; 365 tasks had
more than one assignee. Two people had a second, removed account. Only 13 sheet rows had found their
Mizito project.

**Decision.** A third file, `mizito-extra/1` (labels by type, each project's labels and phases, the deals),
read by `fromMizito(mizito, sheet, extra)` and passed as `--extra`. The owner's answers: a project «در حال
مذاکره» is an opportunity in negotiation plus a draft project linked to it (so its work stays); a sheet row
without a status is on hold. Deals become opportunities (`opportunities` in the neutral shape, written
before projects so a project can name its opportunity); a rejected project is cancelled and its
opportunity lost. The rest as the operations guide says. A project's client still cannot change after it
is made, so all of this is decided before writing.

**Considered.** Updating the records the first move made instead of making them again: the states would
need transitions the process does not allow from where they stand, and wrongly made projects would need
deleting. The Mac's copy was put back to the backup taken before the first move, and the move run again;
the server had not been moved yet.

**Consequences.** On the real files: 69 people, 210 clients (93 with an account manager from a label),
121 opportunities (21 won, 17 lost, 83 open; 3,025 billion rials), 378 projects (77 running, 87 closed,
32 draft in negotiation, 180 on hold, 2 cancelled), 698 tasks (358 with a unit from their phase), 720
comments. 30 empty client workspaces are left out. The 180 on hold are mostly sheet rows the owner left
without a status: each says so in its hold reason.

---

## ADR-109 — The system administrator edits every part of a record

**Context.** The owner (2026-10-30): "I still cannot make many changes in different sections — I cannot
change a project's account owner. I said that as system administrator I want to change every single part."
ADR-104 let them make any record and put it in any state. Changing one already made was another matter:
the API's ordinary edit took the account owner, but no page offered an edit form, and the ordinary edit
locks a record's anchor once it exists (a project's client, a contact's or an opportunity's company, a
brief's opportunity, a proposal's brief, a task's project and source).

**Decision.**
- **One edit shape** in the contracts, `adminEditSchema(path, createSchema)`: every field the record was made
  with, the locked ones included, each optional, and one the record may lack cleared with null; plus what
  the process sets later and no form offers (a project's code in the sheet, opportunity, actual dates, hold
  and cancel reasons; an opportunity's loss reason and win date; why a task is blocked).
- **The API's edit** (`registerCrud`'s PATCH, every kind it serves) parses with that shape for the system
  administrator in their own right (`isSystemAdmin`) and with the ordinary update schema for everyone else.
  The kind's own update step still runs (a lead's duplicate check, a contract's exchange rate).
- **The web's edit** (`QuickEditForm`, beside `QuickCreateForm` and built the same way from the same shape)
  is filled in with the record as it stands and sends only what changed. It is offered as «ویرایش» beside
  the status actions on every record's page, and as a pencil on every row of every list and of the tables
  a project's, a client's and a work order's pages hold (tasks, deliverables, revisions, risks, issues,
  decisions, the status report, contacts).

**What still holds.** The state belongs to the workflow — «تغییر مستقیم وضعیت» (ADR-104), not the form.
A reference must name a record of the same organisation. Every edit is an `UPDATE` audit row under the
administrator, with the record before and after.

---

## ADR-110 — Invoices and bookings are edited too

**Context.** The owner (2026-10-30), after ADR-109: "make invoices and bookings editable too." Neither is
a `registerCrud` kind. An invoice had no edit at all; a booking's (`PUT /bookings/:id`) was its
organiser's, while a draft, and replaced its participants, guests and catering whole.

**Decision.**
- **An invoice** (`PATCH /invoices/:id`, `updateInvoiceSchema`): a draft by whoever holds
  `finance.invoice`, any state by the system administrator. Its totals are recomputed from the lines as
  on creation, at the issue date's rate. What the books need holds for both, each refusal named: never
  below what was received (`INVOICE_BELOW_PAID`); no other currency once something was
  (`INVOICE_CURRENCY_PAID`); nothing reported while the tax system's answer is awaited
  (`INVOICE_TAX_IN_FLIGHT`); once in the accounting export, not its amount, client, kind or date
  (`INVOICE_POSTED` — that is a cancellation, whose reversal the export already writes, and a new
  invoice). A paid or part-paid invoice's state follows the receipts against the new total, as a receipt
  moves it. An edit of one the tax system accepted answers `taxCorrectionDue`, and the page says to send
  the correction. The finance list gives each row the reader may edit a pencil, and the form is the one
  that issues invoices, filled in.
- **A booking**: the system administrator edits any booking at any stage (`editable` for them, the
  organiser's `NOT_EDITABLE` and ownership not asked). A change keeps what still stands — a participant
  who stays keeps their reply, a guest who stays (by name) their arrival and the details the form does
  not carry — for everyone's edits, drafts included. A booking that holds its room, things and people
  holds them again at its new values under the same locks and exclusion constraints as a confirmation,
  or the change is refused (`BOOKING_CONFLICT`); its meeting follows (`meetingFor`). The editor of a
  booking past its draft saves it where it stands, without sending it for approval again.
- **Pickers past their first page.** `EntitySelect` (the forms' and the invoice form's) reads 200, offers
  a search when there are more, and shows the record chosen whether or not the list reaches it.

---

## ADR-111 — Work, in plain words: the workspace and «کارهای من»

**Context.** The owner's brief (2026-11-02): ordinary employees must understand, without training, what
they have to do, why, where to click and what happens next — "the system manages the complexity; the
person sees simplicity". A frontend change only: no schema, API contract, business logic or workflow
engine is touched. The application already gathered everything a person must do in one place
(`/me/work`, roadmap #41), each item with its link and the moves the person may make; what it showed was
a technical reading of it — codes, SLA chips, kind filters, four figure tiles and three tables on the
first page.

**Decision.**
- **A plain-language layer** (`apps/web/src/lib/plain.ts`): every state of every workflow is read as one
  of eight things a person needs to know — new, in progress, awaiting review, returned for correction,
  stopped, approved, done, cancelled (`stageOf`, with the few states a kind of record means otherwise).
  The states themselves are unchanged and still shown on the record's own page. A queue item is read as
  what to do now (`whatToDo`), sorted as a person thinks of it (`groupOf`: returned, urgent, awaiting
  their decision, theirs to do, handed in and with someone else), with its one forward move
  (`forwardMove` — never cancel, reject, block or ask), and opened where it is decided (a form on
  itself).
- **A work card** (`WorkCard`): title and project, the plain status, what to do, the deadline as a
  person says it, and one button — the forward move through `WorkflowActions` in a new `minimal` mode
  (only that move, its reason or extra value asked for as before, no direct state change, edit or
  prerequisites list on a card), or «بررسی و تصمیم» for a decision. Returned work says who sent it back,
  when and why, read from the record's own state history.
- **«میز کار من»** (`/`): one sentence for the day, then returned, urgent and next work as cards; upcoming
  meetings (`/bookings?scope=mine`), new notifications, the person's projects with their plain status
  and health, recently finished tasks. The figures page it replaced stays, as «نمای آماری من»
  (`/overview`).
- **«کارهای من»** (`/my-work`): the same cards in five groups, with a summary sentence; the system
  administrator's `?for=` view, the device's offline copy and the outbox are kept.
- **Notifications open their record** (`NoticeRow`, `pageOf`) and are marked read as they open.
- The help guide's tours and the written manual follow the new pages.

**Limits, said rather than worked around.** `/me/work` does not carry an item's client, requesting
unit, assignee or submission date; the card shows what it carries (project, deadline, state). A
notification about a record kind with no page of its own (a user, a security alert's detail) is read
where it stands.

---

## ADR-112 — Where a record stands, on its own page

**Context.** The owner's brief (2026-11-02) asks every project, and every process, to show its current
stage, the one before and the next, without the workflow engine's details. A record page showed its
state as one badge among the header's buttons.

**Decision.** `StageProgress` (frontend only) draws the main road of a process — lead, opportunity,
brief, proposal, project, work order, task, change request, contract, booking — with the steps passed
ticked and the step the record is on marked; a state off the road (sent back for correction, stopped)
sits on the step it went back to, in its own colour. One sentence says what comes next: the reader's to
take when the server offers them the forward move (`forwardMove`), else whose it is, or that the road has
ended or the record is cancelled. It shows under the header of each of those pages, with the person
responsible where the record names one. The roads are a reading of the declared workflows, kept beside
them; the engine still decides every move.


---

## ADR-113 — A customer's sales journey, step by step

**Context.** The owner's brief (2026-11-02) asks for the sales process as a guided journey: register a
customer with several contacts, its source and introducer and no estimated value; record each meeting
and follow-up (with whom, where, a summary, the next date); turn it into a sale and write the brief;
send it for review, with a plain word on what happens next and on anything sent back. Until now these
were five pages — leads, clients, a client's activities tab, opportunities, briefs — and the order
between them was the salesperson's to know.

**Decision.** Two pages, frontend only, writing through the routes the CRM already has:
- **«ثبت مشتری تازه»** (`/sales/new`, needs `crm.lead.write` and `crm.company.write`): the customer,
  any number of contacts and the lead's two-step source. Saving makes the lead (`POST /leads` — the
  main contact's mobile, checked while typed against `/leads/duplicates` as on the lead form), then the
  client (`POST /companies`), then each contact (`POST /contacts`, the first primary). A save that stops
  half-way remembers what it already made, so trying again does not make it twice. A client already on
  file under the same name is pointed to.
- **«مسیر فروش»** (`/sales/journey/:companyId`, from the new-customer page and a button on every
  client's page): `JourneySteps` (customer → follow-ups → sale and brief → sent) over four numbered
  sections. Follow-ups are activities (`POST /activities`); the brief is `POST /briefs` asked as plain
  questions; the lead moves through its own workflow (`WorkflowActions minimal`) and converts with
  `POST /leads/:id/convert` naming this same client; the brief is sent with its own forward move, and a
  returned brief shows who returned it and why (`ReturnNote`).
- Converting a lead from the leads list now asks which client it is for, defaulting to the one on file
  under the same name, instead of always making a new client.

**Limits, said rather than worked around.** An activity has no contact, place or attachment field, so
the follow-up form writes «با: …» and «محل: …» at the head of its summary. A lead does not name its
client until it is converted, so the journey finds an unconverted lead by its company name. The brief
form asks the main questions; the brief's own page keeps the rest (competitors, constraints, success
criteria) and its completeness score.

---

## ADR-114 — Account's part of a sale, step by step

**Context.** The owner's brief (2026-11-02) asks for a step-by-step account-management process with a
progress indicator. Account's work on a sale ran across the brief, proposal, project and work-order
pages, and — outside the system administrator's direct-create forms (ADR-109) — the web app had no way
to open a project, a proposal or a work order at all, though the API has always offered all three to
Account (`project.write`, `proposal.write`, `workorder.issue`).

**Decision.** Two pages, frontend only, through the existing routes and moves:
- **«میز اکانت»** (`/account`, for `brief.review` or `proposal.write`): every brief past draft, grouped by
  what it waits for — review, in Account's hands, with Sales and the client, sent back — each with one
  plain sentence (`nextFor`) read from the brief's state and its latest proposal's.
- **«مسیر اکانت»** (`/account/journey/:briefId`, from the desk and the brief and proposal pages): six
  `StepSection`s — the brief's facts and gaps with its own moves (approve, or return with a reason);
  `POST /projects` and `POST /proposals` together, filled from the brief; one `POST /work-orders` per unit
  the brief names (or another chosen), its required parts filled from the brief and its owner chosen from
  the unit's people, then issued by its own move; each unit's handed-in output with its declared cost,
  accepted or sent back by the order's own moves; the proposal's figures, final QC and next move; and the
  hand-over to Sales with the client's answer.
- `forwardMove` (ADR-111) now also treats `reopen`, `request_revision`, `client_request_revision`,
  `escalate` and `expire` as moves away from the obvious next step: a handed-in work order's main
  button had been «بازگشت برای اصلاح».

**Limits, said rather than worked around.** A project names its brief but the project list cannot be
filtered by it, so the page reads the client's projects and picks the brief's. Pricing keeps its own
dialog on the proposal page, where its rule (who may set, who may approve) is explained; the journey
links to it.

---

## ADR-115 — Operations' one place, a unit's task at a glance, two decisions for its manager

**Context.** The owner's brief (2026-11-02) asks for an operations workspace (receive the units' work,
review it, return what is incomplete, approve outputs, consolidate proposals); a task view for the
execution units (what, who asked, which project, what to deliver, files, deadline, who is responsible,
comments, submit); and two straightforward decisions for department managers — approve and forward, or
return for correction with a clear reason.

**Decision.** Frontend only:
- **«میز عملیات»** (`/operations`, for `qc.account`, `proposal.integrate`, `workorder.issue` or
  `traffic.manage`): work orders by state across every project — handed in (with the order's own moves),
  questions asked (`ReturnNote` says who asked what, and the answer's move), not yet taken (oldest
  first) — each unit's load, and the proposals between unit outputs and final approval with `nextFor`.
  In this organisation accepting outputs and integrating are Account's (`qc.account`,
  `proposal.integrate`); PMO reads the desk and its buttons appear for whoever holds the move.
- **«این کار در یک نگاه»** (`TaskGlance`, top of a task's page): the order's scope, requester (the task's
  creator), project and client, expected output and format, deadline, assignee, the order's brief, the
  deliverable's files with an upload (`POST /documents` with `deliverableId`), what to do now and its
  one move; a returned task says who returned it and why.
- **Two decisions in QC:** the review dialog asks «تأیید و ارسال» or «برگرداندن برای اصلاح» instead of a
  verdict list; sending back needs a reason, with common reasons one click away, and still raises the
  revision itself (rule 10). A QC card in «کارهای من» opens `/qc?tab=…&review=…`, the review of that
  item, instead of the page's first tab.
- `forwardMove` no longer treats `clarify` — answering a unit's question — as a move away; only
  `request_clarification` is.

**Limits, said rather than worked around.** The brief's "requesting creative studio integration" has no
record of its own here: integration is a move on the proposal, taken by Account. A task's files are its
deliverable's; a task without a deliverable has none to show, and its notes stay in «یادداشت‌ها». The
task's requester is the person who made the task — the work order does not record who issued it.

---

## ADR-116 — Contracts and money by what they wait for; starting work without a contract

**Context.** The owner's brief (2026-11-02) asks to keep finance and legal as they are but make them
simpler to work in (contract preparation, invoice requests, proformas, final approvals, documents);
to support the two contract processes, purchase and sales; and to let work start on a non-contractual
order or instruction instead of forcing every project through a contract. The organisation's rule
(Doc_H §13, `POST /projects/:id/authorize`) already accepts three bases — a signed contract, the
client's official order, an execution order tied to a proforma or invoice — but the web app had no
screen to record one; it was reachable only through a form.

**Decision.** Frontend only:
- **«مجوز شروع کار»** (`StartAuthorization`, on a project without a go-ahead): the three bases as plain
  choices; the client's signed or registered contracts, or its proformas and invoices, offered when the
  basis needs one; the document's number and a note; then the project's own next move. Recording is for
  `project.authorize`; others are told whose it is.
- **«میز قرارداد و مالی»** (`/commercial`, for those who draft, review, approve or sign contracts, issue
  proformas or invoices, or authorise projects): sales contracts by state with one sentence each
  (`contractNext`) and their moves — approve and send back side by side in legal review; proformas and
  invoices from draft to paid with overdue ones marked (`invoiceNext`), linking to the finance page
  where they are issued and paid; projects in `PENDING_AUTHORIZATION`; and outsourcing requests waiting
  for a decision or fulfilment, with their moves.

**Limits, said rather than worked around.** The system holds sales contracts (with the client) only.
A purchase from a supplier is an outsourcing request — request, unit manager, management, approval,
fulfilment — with no contract record of its own, so the brief's ten-step purchase contract (legal
review, draft, financial review, supplier negotiation, signing, guarantees) cannot be shown as a road
without a backend change; the desk shows the purchase as it is. Invoice rows do not carry their moves
in the list, so the desk links to the finance page for issuing, sending and recording payments.

---

## ADR-117 — A project at a glance

**Context.** The owner's brief (2026-11-02) asks every project's overview to answer: what is the
current status, what has been completed, what is in progress, what is the next step, who is
responsible, and is anything blocked. Project 360 had all of it, across tabs and tables.

**Decision.** `ProjectGlance` opens the project's overview: the plain stage and health and the account
owner; tasks and deliverables done out of their totals; tasks in progress with their assignees; the
next four deadlines among open tasks and deliverables; what is stuck or late — blocked tasks with
their reason, overdue tasks with days late and assignee, work orders waiting on a unit's question,
open issues, breached SLA clocks — and each unit's work-order owner. `glance()` reads only what
`/projects/:id/360` already returns.

**Limits.** "Next" is by deadline; a project's milestones and critical path stay on its schedule tab,
which has its own data.

---

## ADR-118 — One search for records, colleagues and answers

**Context.** The owner's brief (2026-11-02) asks for a global search by customer, project, contract
number, task, employee name and other business identifiers, with results shown simply. `/search`
covered clients, opportunities, projects, tasks, contracts (title, code, number), briefs and proposals;
not colleagues or work orders.

**Decision.** Frontend only, in the top bar's search: colleagues found in `/people` (name, job, email,
with Persian letters folded the way the guide's search folds them) and work orders from
`/work-orders?q=` join the server's groups; each result shows its plain status (`StagePill`) and a
second line where one helps (a colleague's job, an order's project); and a question is answered from
the guide (`searchGuide`, among the sections the person may open), the answer's own text under it —
choosing it takes them to its page and starts the tour at that step (`guideBus` `tour` now navigates
first when the section is another page's), or, for one record's page, which has no address of its own,
opens the guide.

**Limits.** Leads and invoices are not searched here: leads have no page of their own to open and
invoices no text search; both are found on their own lists.

---

## ADR-119 — A lead's conversion names only the caller's own client

**Context.** `POST /leads/:id/convert` took `companyId` from the body as it came and filed the new
opportunity — and the lead's conversion — under it, without asking whose client it was. With more than
one organisation on an installation (roadmap #50), a person in one could attach a sale to another's
client. The sales journey and the leads list now name the client on every conversion (ADR-113), so the
gap was no longer theoretical.

**Decision.** The body is read through `convertLeadSchema` (an id, a title, a non-negative value) and a
named client is checked with `assertOwnReferences` before anything is made: another organisation's
client answers `422 UNKNOWN_REFERENCE`, exactly as a client that does not exist (SEC-12), and the lead
stays as it was. With no client named, a new one is made in the caller's organisation, as before.
Test 082.

---

## ADR-120 — The out-of-home process: the media manager's approval and the execution journey

**Context.** The owner's «فرآیند محیطی» (2026-11-02) breaks the out-of-home unit's work into steps. Its
sales part — brief, order to the unit, the unit's proposal checked and priced, the proposal approved
and handed to Sales with its margin, sent back for changes — is the account journey (ADR-114); it left
open who approves the proposal, and the owner answered: the media unit's manager too. Its execution
part — contract and go-ahead, the execution order with the contracted proposal, the display artwork
(who resizes it: Hiva's studio, the media owner, or the client; the client's approval; back to the
choice if refused; the files to the unit), and the start, periodic and end-of-display reports each sent
for the client's approval — had pieces in the system but no path through them. In the organisation the
out-of-home unit is the media unit (ME) and the studio («آتلیه») the creative unit (CR).

**Decision.**
- **The media manager's approval.** The proposal gains a state, `UNIT_APPROVAL`, between `PRICING` and
  `FINAL_QC` (migration `20261102120000_ooh_process` widens its check). A proposal with a standing order
  to the media unit goes there (`send_to_unit_approval`, guard `proposal.hasMediaWork`) and cannot skip
  it (`send_to_final_qc` now guards `proposal.noMediaWork`); others go to final QC as before. Approving
  (`unit_approve`) and sending back for repricing with a reason (`unit_return`) need the new permission
  `proposal.unit_approve` (given to `UNIT_MANAGER`) and the guard `proposal.byMediaManager` — the actor
  is in the media unit — so another unit's manager, or a full-access role, cannot stand in. The item
  waits in the media manager's `/me/work` (kind `unitApproval`). An organisation that edited its
  `UNIT_MANAGER` grants adds the permission by hand.
- **What a deliverable is.** `deliverables.kind` (nullable; `OOH_ARTWORK`, `OOH_START_REPORT`,
  `OOH_PERIODIC_REPORT`, `OOH_END_REPORT`, checked in the database) and `workOrderId` are accepted on
  create, so the artwork and reports are told apart and sit under the order their unit sees.
- **«مسیر اجرای محیطی»** (`/projects/:id/ooh`, from Project 360 and the account journey once the client
  approved): the go-ahead (ADR-116); the execution order — the media unit's order made for the project
  rather than its proposal — through the shared `UnitOrderForm`; the display's dates and report
  interval turned into report deliverables (`reportPlan`); the artwork as one `OOH_ARTWORK` deliverable
  whose unit says who prepares it (CR with its own studio order, ME under the execution order, A for the
  client's own files), changed when the client refuses; its files handed to the unit as a task on the
  execution order (`deliverableId`, the order's owner); each report through its own road to the client's
  approval (`ClientApprovalsPanel`), and periodic reports added at will.

**Limits.** The margin table Sales receives is the proposal's own cost, price and margin, as before. A
client's own artwork needs no client approval and is handed over once its files are in. Switching the
artwork from the studio or media owner to the client keeps its earlier order link.

---

## ADR-121 — A way back on every page, and files on every record

**Context.** The owner (2026-11-06): file attachment in every section, and a back button on every page.
Files could be filed against eight kinds of record through a column each, so a lead, a task, a brief, an
invoice or a risk had nowhere to hold one.

**Decision.**
- **«بازگشت»** sits in the shell, above every page: it steps back through the router's own history, or,
  on a page opened straight from a link, goes to the page above (`parentOf`). The workspace, being the
  top, has none. The client portal's pages already have theirs.
- **`documents.recordType` / `recordId`** attach a file to any of `FILE_RECORD_TYPES`, on that record
  alone (`RECORD_FILE_ALONE`), in the caller's organisation (`UNKNOWN_REFERENCE`, one answer for none and
  another's). A column of its own stays for the records that had one.
- **A record's file is read as the record is.** Every route that reads a file passes through
  `mayReadFile`: the record kind's read permission — an invoice's file is Finance's, not everyone's who
  may read files — and, for a booking, that booking's own visibility. Someone who may not read the
  record cannot attach to it either.
- **In the web app**, `FileShelf` is the one place files are shown, opened and added. `PageHeader` offers
  «پیوست‌ها» on every page that is one record (`targetOfPage`), so a new record page needs one line
  there; `AttachButton` is the paperclip on records that are rows of another page. The follow-up form
  attaches as it saves.

**Limits.** A form that makes a new record attaches once the record exists, from the record — the
follow-up form is the exception, because the owner's brief named files on follow-ups. The deployment
projects and venues keep their own file panels, with their own evidence rules (ADR-103).

---

## ADR-122 — Whatever is typed is a draft until it is saved or deleted

**Context.** The owner (2026-11-06): a field filled in any section is saved as a draft automatically,
unless the person deletes it. There are some ninety dialogs and many page forms, each with its own state,
so a change form by form would never be finished and the next form would be forgotten.

**Decision.**
- **In the shared controls.** `Input`, `Textarea`, `Select`, `Checkbox` and `JalaliDateInput` bind
  themselves (`useDraftControl`) to the place they are in: the page, or a dialog on it (`Modal` is a
  `DraftScope`). A field is named by its `Field` label and the section around it. A control outside a
  field or a dialog is a filter, not a form, and is left alone; a text area always counts. A choice that
  is no input — a card picked, a list of rows — uses `useDraftState`.
- **On the server, for the person alone** (`user_drafts`, `GET/PUT/DELETE /me/drafts`): it follows them
  across devices and survives a cleared browser. Every route is the caller's own rows; no role reads
  another's, the system administrator included. A draft is not a record, so it is not audited.
- **Coming back**, each field is given its text through its own `onChange`, one at a time with a tick
  between, because most forms build their next state from the last render's.
- **It goes** when the form is saved or the person deletes it, and only then. A write that succeeds right
  after a click inside a dialog or section ends that form's draft (`onMutation`, `mutated`); a failed save,
  a cancel or closing the window keeps it. «پیش‌نویس‌های من» (`/drafts`) lists them with their text.
- **Never another record's.** Each field keeps what it held when typing began (`base`); a draft whose
  `base` differs from what the dialog opens with belongs to another record and is not poured in. Dialogs
  with blank fields opened from a row carry a `draftKey` naming the record (a workflow move's reason, a QC
  review, a payment reversed).
- **Never kept:** `password`, `file`, `hidden` and search fields, one-time codes, anything labelled as a
  password, code, key or token whatever its type says; and all of `/chat`, `/ai`, `/admin`, `/install`,
  `/onboarding` and `/rules`, where a draft has no place or the fields are configuration.

**Limits.** A form that fills itself in after opening may overwrite what was restored until the next
edit. A dialog's draft comes back when that dialog is opened; the list cannot open it. The mobile page
(`/m`) and the client portal do not keep drafts.

## ADR-123 — The file's name settles its type, and its bytes must agree

**Context.** The owner (2026-11-06): files mean PDF, JPEG, PNG, Excel, Word and the like. Those were on the
allow-list, yet the type was the browser's word for the file, and browsers disagree: a `.xlsx` on a machine
without Office arrives as `octet-stream`, a `.zip` from Windows as `x-zip-compressed`, a `.csv` as an Excel
file. Each was refused with a message quoting that word. Once attached, a Word or Excel file could not be
opened at all: the shelf asked for a preview, which those types do not have, and a PDF came back as an
opaque blob the browser saved under a random name. The studio's own formats were not accepted.

**Decision.**
- **`TYPE_BY_EXT` in `routes/documents.ts` is the allow-list.** The extension decides the type; a name with
  no known extension falls back to the declared type. `signatureMatches` then holds the bytes to that type,
  so a program renamed `.xlsx` is refused as it was renamed `.pdf`, and nothing the browser says widens it.
- **Text has no signature**, so a text file's name must say text too: `.html`, `.svg` or `.bat` sent as
  `text/plain` is refused. UTF-16 text is accepted by its byte-order mark; Excel's «Unicode text» is how
  Persian often leaves a sheet.
- **Added:** TIFF, BMP, HEIC, Photoshop, Illustrator, EPS, InDesign, CorelDRAW (the print shops' format),
  RTF, OpenDocument, RAR, 7z, MOV, WebM, AVI, MP3, WAV, M4A, OGG. **Still refused:** SVG, HTML and
  anything executable.
- **«Image» no longer means «the browser can draw it».** `isViewableImage` (contracts) names the ones it
  can; preview, thumbnails, annotation, QC evidence, chat pictures and venue photos use it, so a Photoshop
  file is handed over, never shown as a broken picture.
- **Opening a file** (`openFile`): a PDF or a picture opens in a tab through the audited preview, given its
  type back on the client. The tab opens on the click, since one opened after the fetch is blocked as a
  popup, and a blocked tab falls back to a download. Anything else downloads under its own name, Persian
  included. The API's answer is unchanged: every file still leaves as an opaque attachment. A blob tab
  inherits the app's CSP; checked in Chromium under the production policy, `object-src 'none'` does not
  stop its PDF viewer.
- **A refusal says why:** the name of the file and what is accepted, not a MIME type.

**Limits.** A container is checked as a container: any ZIP passes as a `.docx`, any RIFF as a `.wav`, any
ISO media file as a `.mov`. The size limit is unchanged at `MAX_UPLOAD_MB` (25 MB; nginx 32 MB), which is
small for Photoshop files and video; raising it means both settings and the disk. (ADR-124 removed it.)

## ADR-124 — A file has no size limit; the disk does

**Context.** The owner (2026-11-06), asked whether to raise the 25 MB limit: «سقف آپلود نداشته باشد». An
attachment already streamed to disk, so the number itself was easy to remove. What was not: 25 MB was also
what made several other things safe, none of which said so.

**Decision.** Attachments (every record, chat included) and the guide's videos have no size limit.
`POST /documents` and `POST /guide/videos` lift the multipart limit, and nginx counts nothing on those two
paths and passes the body straight through. What the limit used to protect is now protected by name:

- **The disk.** It is the real limit, and PostgreSQL shares it: a full disk stops everything, not just the
  upload. An upload stays out of `STORAGE_RESERVE_MB` (1 GB): checked against `Content-Length` before a byte
  is read, again every 64 MB as it runs (other uploads, or a body that declares nothing), and on `ENOSPC`.
  The answer is 507 `DISK_FULL`, and nothing is left behind. An organisation's quota is checked the same way
  before reading, so a file larger than the quota is not written first and removed after.
- **Memory.** Whatever reads a file whole still needs a bound, or one request stops the API for everyone.
  `MAX_UPLOAD_MB` becomes `IN_MEMORY_FILE_MB` (25 MB), the name of what it now is. It stays the multipart
  default, so an Excel import or a voice note is refused above it, and `fitsInMemory` guards what reads
  stored files: the PDF and image readers keep what the headers say and mark the brand scan `TOO_LARGE`, so
  the hourly job does not read them again; a bundle leaves the file out and names it on its index; e-signature
  refuses with `ESIGN_DOCUMENT_TOO_LARGE`, because the provider needs the whole PDF.
- **The size column.** `sizeBytes` was an `INTEGER`, which ends at 2 GiB. It is now `DOUBLE PRECISION`, exact
  to 8 PiB. `BIGINT` would be the usual choice, but Prisma returns a `bigint` that `JSON.stringify` refuses,
  in some twenty reads and in audit rows, for no gain at any size a file can have.
- **A refused upload must still be answered.** Once nginx stops holding the body, a refusal reaches the
  sender mid-upload. A refused type drains the rest (`resume`); a refusal before `req.file()` is drained by
  node; a stream stopped part-way closes the connection with its answer, since nothing reads what follows.

**Alongside.** nginx's general limit goes from 32 MB to 110 MB, because a meeting's recording is allowed
100 MB and was being stopped at 32.

**Not changed.** A profile photo (10 MB), a meeting's recording (100 MB) and imports keep their limits: they
are read whole into memory, and none is a file people need to keep at any size.

**Checked** in Chromium through the real `nginx.conf` (1.27): a 3 GiB file uploaded in 14 s with the API at
288 MB throughout, its size and SHA-256 exact, and came back in 15 s; a refused 300 MB file answered in under
a second; 3 GiB with 500 MB of disk left was refused in 6 s; a body with no declared size was stopped after
532 MB, with nothing left on disk.

**Limits.** A download is held by the browser before it is saved. A normal Chrome window handled 3 GiB, but a
private window holds it in memory and stops near 2 GiB, which now says so; Firefox and Safari were not tried.
There is no progress bar, and closing the tab stops an upload, which cannot resume. A proxy in front of `web`
keeps its own limit until it is dropped too.


## ADR-125 — Invoices are issued in هیوا or خط تیره, on that company's own form

**Context.** The owner (2026-11-07), with two workbooks, «فاکتور هیوا.xlsx» and «فاکتور خط تیره.xlsx»:
"For the company's invoices, the user first chooses Hiva or Khat-e Tireh, then the data is entered or read
from the client's data, then the invoice comes out in this same format." The two are the official Iranian
sales-invoice layout, each with its company's details, fonts and borders; an invoice had no seller at all,
its lines no goods code, unit or discount, and its PDF was the system's general layout.

**Decision.**
- **A seller per form.** `InvoiceSeller` holds a company invoices are issued in, one per form and
  organisation, made by the reference sync from what the owner's files printed and never touched by it
  again: its details are finance's (`PUT /invoice-sellers/:id`, `finance.settle`, audited) to correct. An
  invoice names its seller and keeps `sellerDetails` as they stood when it was issued; a draft follows a
  correction, an issued invoice keeps what it printed.
- **The seller first.** A new invoice opens on the choice of company and shows nothing else until it is
  made. The buyer is then read from the client (`GET /invoices/buyer/:companyId`) and can be completed or
  typed over; it is kept on the invoice as printed (`buyer`). With «fill the client's blanks» on, what it
  adds goes back to the client's record — only into fields still blank there, audited as the client's
  change. A client gains `province`, `county` and `city`, which the form asks for.
- **The lines the form has.** A line gains its goods code, unit and discount; the discount comes off before
  the tax, as the form computes (7 − 8), and may not exceed its line. The tax system is told it (`dis`,
  `tdis`), and a 13-digit goods code is the line's service code.
- **The owner's own workbook is the output.** `src/invoices/forms/*.xlsx` are the owner's files, emptied
  where an invoice is written: every border, font, drawing and print setting as they made them. The server
  edits the sheet's XML in those cells and nowhere else: digits into their boxes, the amounts as live
  formulas with their values beside them, rows added below the last line row for a longer invoice with
  everything beneath — merges, drawings, the print area — moved down. A wrapped text grows its row, since
  Excel cannot fit a merged cell itself.
- **The PDF is drawn from that workbook,** cell by cell, so the two say the same thing in the same place. It
  is set in the bundled Vazirmatn, since a server has none of the owner's fonts; a value too long for its
  cell wraps rather than being cut; numbers keep Excel's left-to-right order in Persian digits; and a form a
  little taller than the page is shrunk onto one, as Excel's fit-to-page would. It prints with no running
  header or footer: it is the company's document, and the export is in the audit trail.
- **Two taxpayers, one profile.** The taxpayer profile is one company's. An invoice of the other is refused
  with a problem naming it (`tins`) rather than reported under this one's number.

**What the owner's files were changed in, and why.** The sheet is named «فاکتور», not after the last client
it was used for; the author, the Canon driver settings, the calculation cache and a desktop path are gone,
and the strings no cell used any more were emptied; the fixed «*» box beside «نقدی» is gone and the sale
terms are marked `[*]` in the text, since the invoice decides which applies; the one line row of خط تیره has
a thin bottom edge, so it repeats cleanly (the totals row draws the thick one); text cells wrap; the number
goes in the header's empty cell; خط تیره's page is set to A4.

**Found in the owner's data, and reported to them.** The IBAN خط تیره's file printed fails its check digits;
the one beside it, from the account number printed in the same line, passes and is used. Both national IDs
fail the standard check digit, which all eleven of the clients' IDs on file pass. Both companies show the
same postal code, though one is in Qeshm and one in Tehran. خط تیره's address says «خیابن». None of these
was changed beyond the IBAN.

**Alongside, found while testing.** Editing a media intermediary invoice (#31, ADR-110) dropped its lines'
`passThrough` and `mediaOrderId`, since the line schema did not carry them: from the next save on, the
media's cost counted as the agency's revenue, in revenue recognition and in the accounting vouchers. A line
now keeps both through an edit; a `mediaOrderId` must be one of the organisation's orders and, on an edit,
one this invoice bills or none yet (`INVOICE_MEDIA_ORDER`).

**Limits.** Accounting export does not yet separate the two companies' books. The PDF is not in the owner's
fonts. An invoice from before has no seller: its Excel is refused until one is chosen, and its PDF keeps
the general layout.


## ADR-126 — What testing the whole project as every user found (2026-11-07)

**Context.** The owner, after ADR-125: test the whole project from the view of every user, engineer and
stakeholder, again and again, until it works without a flaw. Each round: the type check, every API and web
test, the tenant and unbounded-read scans; every page as each of the twelve roles on a desktop and a phone
(`scripts/screen-sweep.ts`); every page each role is shown, for a part the server refuses it
(`scripts/visibility-audit.ts`); contrast in light and dark (`scripts/contrast-audit.ts`); and the invoice
journey end to end in Chromium — all on the test copy, never on the owner's data.

**Found and fixed.**
- **Media pass-through was lost on an edit** (#31): see ADR-125. The costliest: revenue and the accounting
  export counted a vendor's media as the agency's income from the next save of a media invoice.
- **A file gone from the disk answered «Route GET:… not found»** in English, as if the address were wrong —
  a file purged after its retention, or a database restored without its files. Download and preview now
  answer `FILE_PURGED` (410) or `FILE_MISSING` (404), in Persian.
- **A stack with the reference sync off had no invoice sellers,** so issuing stopped at its first step; they
  are made where they are read, and an empty list says so.
- **The company chosen was kept in the page's draft, not the dialog's,** so the dialog did not say a draft
  was brought back and «حذف پیش‌نویس» left it.
- **A download took the plain name a server sends old browsers** (`invoice-F-12.xlsx`) rather than the full
  one (`filename*`, «فاکتور F-12.xlsx»).
- **A refused field said only that something was wrong:** the sellers' form now says what (a wrong IBAN).
- **A seller saved with fewer fields cleared the rest;** what is not sent is now left as it was.
- **On a phone, booking and voucher codes broke over two lines;** they stay whole.
- **The invoice list ran wider than its card at 1440 px;** the seller sits under the type, Excel and PDF
  beside the row's other actions.
- **«MEETING» on a client's communications tab,** as the API spells it; now in words.
- **A role's access note in the rule versions carried Latin digits** among Persian words; now Persian.
- **The current step of a rental project read 2.78:1 in the dark** (white on the lifted violet); it is
  drawn as the other step bars are, 8.1:1 light and 10.1:1 dark.

**Clean.** The visibility audit found no part of any screen the server refuses to any of the twelve roles.
API 930/930, web 466/466.

**Seen and left, as data, not the app:** five test leads named «سرنخ 1…5»; on the test copy, a brand image
whose file is not on its disk (the page shows an empty frame, no error); stored texts — a sent SMS, a brief's
answers — shown as they were written.

**Not covered:** Firefox and Safari; the owner's server; the client portal's own pages beyond what the
sweeps open; and the Excel output opened in Excel itself (it was read back with openpyxl and exceljs, and
the forms were previewed by Quick Look).

## ADR-127 — Each person sees their own records; a unit's manager their unit's; the managers above, everyone's

**Context.** The owner (2026-11-14): «هر کاربر باید وظایف، پروژه‌ها و موارد مربوط به خودش را صرفاً دسترسی
داشته باشد، مدیر هر بخش برای تمام نفرات بخش خودش و مدیران بالاتر برای همه را». Until now a permission
such as `crm.lead.read` opened every lead of the organisation.

**Decision.** A permission still says *what kind* of record a person may read; a new reach says *which*
(`src/auth/visibility.ts`).
- `record.see_all` — the system administrator, the CEO, the deputy and the PMO manager: everything.
- `record.see_unit` — a unit's manager (and the account, sales, finance and legal managers): the records
  of everyone in the units they manage (`Department.managerId`) or belong to.
- `record.see_commercial` — finance and legal: every client, project, contract, invoice and payment, as
  their work needs; not the creative unit's tasks.
- Everyone else: what names them — owner, assignee, creator, RACI, allocation, work order, approver.
  The hand-offs the process makes stay open: a submitted brief to whoever reviews briefs, an unowned
  lead to whoever may take leads, a proposal or deliverable to the units its work orders name.

Lists, detail pages, search, files, PDF bundles and the assistant all read through the same rule. A
record out of reach answers 404, as one that does not exist; a caller without the permission at all
still gets the 403 that names it. The three reach permissions sit in their own group in the role
editor, so an organisation can widen a role.

## ADR-128 — Back one step to correct a mistake: with the manager's approval, or at once for a manager

**Context.** The owner (2026-11-14): «کاربران درصورت اشتباه در هر مرحله باید بتوانند با تأیید مدیر خود به
مرحلهٔ قبلی برگردند و ویرایش انجام بدهند، مدیران نیاز به تأیید کسی ندارند».

**Decision** (`src/workflow/step-back.ts`, table `step_back_requests`).
- The step before is the state the record last arrived from by a move that was not itself a step
  back — so going back twice goes back two steps.
- A manager over the record (its unit's, or one who sees everyone's) takes it back at once.
- Anyone who may read the record may ask. The request goes to their unit's manager (the CEO or deputy
  when the unit has none), who is notified and decides from the record's page or «کارهای من».
- Approved, the record goes back and its history gains a `step_back` transition naming who asked and
  who approved. A request the record has moved past lapses instead of jumping it back.
- Not for an invoice in the accounting export or reported to the taxpayer system: that one is
  corrected by a correction or cancellation, as the law asks.

## ADR-129 — The assistant for several people at once, and the way in from outside the office

**Context.** The owner (2026-11-14): the model is slow; several people must use it at once and get the
fastest answer; and colleagues outside the office cannot reach the server at all. Asked how, the owner
chose a port opened on the office router.

**Decision — the model.** `qwen3:30b` thinks before every answer whatever the request says, and on the
server's CPUs that hidden thinking was most of the wait. Its instruct build,
`qwen3:30b-a3b-instruct-2507-q4_K_M`, answers at once with the same strength; the installer now picks
it. Measured on the server: 14.7 tokens a second written, 39 s to load cold. So the API loads the model
as it starts, `OLLAMA_KEEP_ALIVE` is a setting the API sends too (`-1`: always loaded), and
`CHAT_CONCURRENCY` with Ollama's `OLLAMA_NUM_PARALLEL` lets several answers be written together — 4 on a
CPU of 48 GB — with the KV cache in q8_0 so the slots fit. The system prompt and tools stay first and
unchanged, the page's context last, so each slot reuses what it already read.

**Decision — the way in.** An optional `proxy` service (Caddy, profile `https`) on ports 80 and 443,
with a Let's Encrypt certificate it renews itself, for the name in `PUBLIC_HOST`. `/api` goes to the API
in one hop, so `TRUST_PROXY=1` keeps counting each client's own address; the rest goes to the web
container. `hivamis remote HOST` sets it up; the router and the DNS record are the owner's. Port 8080
stays the office's way in.

**Not done here.** The domain name and the office's fixed public address are the owner's to provide;
until then the proxy is off on the server.

## ADR-130 — A fresh start that keeps the colleagues

**Context.** The owner (2026-11-14): «کاربران (همکاران) را نگه‌دار، تمام اطلاعات مربوط به مشتریان و
پروژه‌ها را پاک کن، باید همه چیز را کاربران از اول خودشان وارد کنند»; asked what else stays: the
suppliers, and the marketers and referring companies.

**Decision.** `org:reset --keep-people --as EMAIL` (and `hivamis reset --keep-people --admin EMAIL`):
- kept — every person as they are (roles, unit, position, team, photo, sign-ins, sessions, leave,
  delegations), what the organisation is (as ADR-100 keeps it), suppliers and their evaluations,
  lead referrers, the invoice sellers, integrations, and the history (audit trail, transitions,
  counters);
- deleted — everything else the organisation holds: clients, contacts, leads, deals, briefs,
  proposals, projects, tasks, contracts, invoices, payments, files, the venues database, chats,
  notifications, the assistant's conversations.

It says what it will delete, asks for `RESET`, backs up first, and writes `ORGANIZATION_FRESH_START`
to the audit trail.

## ADR-131 — More people at once: each signed-in person is counted as themselves

**Context.** The owner (2026-11-16): «با افزایش تعداد کاربران، سیستم و سرور از کار می‌افتد». The server
itself was idle (load 0.0, no restarts, no memory kills). Its logs showed what people met: every
colleague reaches it through the office router, so all of them arrived from one address and shared
one budget of 300 requests a minute; and a session reloaded a few times in a minute ran past ten
renewals and was refused for the rest of it — 44 refusals in a row for one person in the logs.
Over plain http browsers give tabs no lock to take turns renewing with, so two tabs renewing in the
same moment looked like a stolen token and signed the person out everywhere.

**Decision.**
- The general limit counts a signed-in person by their verified token (`user:<id>`); what has no
  valid token stays the address's. A made-up token buys no bucket of its own.
- Renewals have their own budget, `REFRESH_RATE_LIMIT_MAX` (60 a minute per session); sign-in
  attempts per address rise to 30 (`LOGIN_RATE_LIMIT_MAX`), as an office is one address.
- A rotated token presented again within ten seconds of its trade is another tab: `409 REFRESH_RACE`,
  the page tries once more with the cookie it now has, and nothing ends. Later it is still treated
  as theft and every session ends.

## ADR-132 — Deleting a record for good

**Context.** The owner (2026-11-16): «امکان حذف کامل سرنخ، مشتری و… وجود ندارد».

**Decision.** `record.delete` (managers by default) deletes a record with everything that hangs off
it: `GET /records/:kind/:id/deletion` says what first, `DELETE /records/:kind/:id` does it. What hangs
off it is read from the schema — required relations and cascades, children first — plus what names it
by kind and id, and its files (deleted from the disk after the commit). Only records the person sees
(ADR-127). Refused when it would take a person, a unit or the history, or an invoice that reached the
accounting export or the taxpayer system. The audit trail and workflow transitions stay, and the
deletion is written there with what it took and why. «حذف کامل» sits beside «ویرایش» on every record.

## ADR-133 — Units the organisation adds and deletes, landlines, and the coding instruction

**Context.** The owner (2026-11-16): units and teams could not be added or deleted; only mobile numbers
were accepted; and the units' coding follows the attached instruction QA-WI-001/00 — a nine-character
document code, unit-type-serial/revision (`QA-FR-007/01`), with a two-letter code per unit.

**Decision.**
- Each unit has `shortCode`, its two letters by the instruction: management MA, sales SA, account AC,
  strategy QC, idea & execution IC (Creative's new name), media MD, digital marketing PM, finance FA;
  legal and operations, absent from the table, keep LG and OP. The instruction's other units —
  VP, QA, IT, HR, CO and the warehouse (ST) — were made once for each organisation.
- The administrator adds a unit (name and two letters), deletes one of the organisation's own once
  nobody is in it, and deletes a team outright. The ten process units stay, as work is routed to them;
  their names, codes and managers are the organisation's.
- Every form shows its document code: its owner unit's letters, FR, its serial among that unit's
  forms, and its revision (`SA-FR-001/00`). `documentCode()` and the type table are in the contracts.
- A client's phone is a mobile or a landline (`normalizeIranPhone`): `02188776655`, eight digits
  without the area code, or a four- or five-digit national number. Colleagues' own numbers, which
  receive codes by SMS, stay mobile.

**And simpler to use.** The sidebar keeps the everyday pages; the occasional ones (drafts, colleagues,
changes, traffic, suppliers, overview, memory, rules, booking administration, onboarding) are under
«بیشتر», open when one of them is on screen or the person opens it.

## ADR-134 — Account edits anything; notes on every record; a form's files before it is saved

**Context.** The owner (2026-11-17): every account colleague should be able to edit anything; a form's
attachments waited for the form to be submitted — leave them open; every colleague should be able to
write notes in every part of the system, and wherever files are attached, a note too — instead of a
file or with it.

**Decision — account.** `record.edit_all` edits every field of a record, as only the system
administrator could (ADR-104): the generic edit takes the full schema and accepts the holder for every
kind, whether or not it holds that kind's write permission. Both account roles hold it, and see every
record (`record.see_all`); the account executive also reads leads. To fit Doc_H's separation of duties —
which the governance tests hold the system to — editing is not creating, approving or signing: account
still does not register or convert leads, sign off final QC, settle, or sign contracts. Where an
organisation saved its own permissions for a role, `cli roles:add-defaults --role CODE --as EMAIL
--commit` adds what the default gained, as a new version of the grant, taking nothing away.

**Decision — notes.** `GET/POST /notes` and `DELETE /notes/:id` on the same targets as files (ADR-121),
behind the same gate: whoever may read a record's files reads and writes its notes. A note is words,
files, or both (`comments.documentIds`); it is taken back by its writer or the system administrator,
and goes with its record when that is deleted (ADR-132). The files panel became «یادداشت و پیوست»:
one box for a note and its files, the notes newest first with what came with each, then the files on
their own — on every record page's header and every paperclip, venues and deployment projects added.

**Decision — form files.** The attachment field uploads as files are chosen; when the form is saved,
the writer's own unfiled files named in it are filed on the submission (`documents.submissionId`), and
the decision dialog shows the form's notes and files.

## ADR-135 — Metro advertising: lines, trains, wagons and their spaces; bookings, money, reminders, reports

**Context.** The owner (2026-11-17): a module for the metro like venues and rentals, with the stations of
Tehran and Karaj from the operator's map they sent; everything in it added, removed and edited — data,
pictures, reports; the metro's ad spaces are the body, the panels (کتیبه) and the handles; a line has
trains and a train has wagons, all editable; and in the end a database of bookings with amounts,
notices, reports and attachments.

**Decision.**
- **Inventory** (`metro_lines`, `metro_stations`, `metro_trains`, `metro_wagons`, `metro_ad_spaces`):
  a line has stations (ordered, a branch named, interchange, under construction) and trains; a train
  has numbered wagons; a wagon carries spaces of three kinds, each with a quantity — one body, eight
  panels, forty handles by default — a size and a monthly price per unit. A train is made with its
  wagons in one step, each with the spaces asked for; every part is added, edited and deleted, and
  carries notes, photos and files (records.ts, ADR-134).
- **The map.** The seven lines and their 170 stations (Line 5 to Karaj and Golshahr; the airport and
  Mehrabad branches) are laid down once per organisation by the reference sync, marked in
  `metro_settings`; deleted afterwards, they stay deleted. The catalogue is data
  (`metro-catalogue.ts`), not interface text.
- **Bookings** (`metro_bookings`, `metro_booking_items`, `metro_payments`): a client (a company or a
  name), a project, dates, the units of each space; HOLD → CONFIRMED → ACTIVE → ENDED, or CANCELLED with
  a reason. Over any shared day, holds, confirmed and running bookings may not take more of a space
  than it has (`assertFree`, under an advisory lock); the amount is suggested from the monthly prices by
  the day and may be changed; payments give the balance. A space, wagon, train or line a live booking
  holds is not deleted.
- **Notices.** A new booking and each move are told to whoever books metro spaces and to its owner; the
  daily `metro:remind` starts and ends bookings by their dates, tells of one ending within the
  organisation's days (7) once, and of a hold left past its days (3) once.
- **Reports.** Occupancy in unit-days by line and kind, money billed, received and outstanding, by
  state and client, and the period's bookings as a CSV Excel opens in Persian.
- **Permissions.** `metro.read`, `metro.write` (inventory), `metro.book` (bookings and payments);
  operations write, account and sales book, units and finance read.

## ADR-136 — One source of truth: missing links, conversion through its form, revisions on every rejection, one search, one client page, a data review

**Context.** The owner's system-wide brief (2026-11-18) asks for a single source of truth across modules: records
linked by key rather than matched by name or phone, centralised validation, consistent search and screens,
and ambiguous records flagged rather than merged. The audit (docs/audit-2026-11-18.md) found, among others:
eleven id columns naming another record with no foreign key; four converted leads on the server tied to no
client, because the lead's bare state button converted without making the client and opportunity; a
deliverable rejected from its own button sitting in REVISION_REQUIRED with no revision; a removed manager
leaving a unit pointing at no one; global search covering seven kinds of record out of fifteen; and the
client page missing the client's leads, out-of-home projects, rentals and metro bookings.

**Decision.**
- **Foreign keys** (migration `20261118120000_missing_links`) for `departments.managerId`, `handoffs.companyId`
  and `.contractId`, `execution_authorizations.contractId` and `.invoiceId`, `settlements.projectId`,
  `supplier_evaluations.projectId`, `media_orders.workOrderId`, `signature_signers.contactId`,
  `site_reminders.siteProjectId`, `metro_bookings.ownerId`. The office server was checked read-only first: no
  row points at a missing record. The migration rewrites nothing except a unit manager id that names a person
  who no longer exists at all; if any other column has such a row, the constraint fails and the upgrade stops.
  A unit's manager and a booking's owner are now history to `removeUser`. Removing such a person keeps their
  name there instead of deleting them and leaving the id dangling. Deleting a client (ADR-132) now takes its
  handoffs; before, they were left pointing at nothing.
- **Converting a lead** goes only through its form (`POST /leads/:id/convert`), which makes or picks the
  client and opens the opportunity in one transaction. The bare move is refused by the guard
  `lead.throughConversion`, and the leads list no longer shows it beside the conversion button.
- **Rejecting a deliverable** (`qc_reject`, `client_reject`) always leaves one open revision: the effect
  makes it from the move's reason when the QC form has not already made one.
- **Search** covers leads (phone in Persian digits included), a client's people, invoices, suppliers, venues,
  out-of-home projects and metro bookings, each under its read permission and the caller's reach, and says
  where each opens. Every list built on the shared CRUD searches by the record's code, and opens with `?q=`.
- **The client page** gains «سرنخ‌ها و خدمات دیگر»: the leads it came as, its out-of-home projects, rentals
  and metro bookings, each under its own permission.
- **Data review** (`GET /data-review`, page `/data-review`): clients whose names mean the same thing
  (Arabic/Persian letters, joiners, «شرکت» and spacing folded), one phone on several people, leads tied to no
  client whose name is a client's or that were converted without one, and units whose manager is gone. It
  merges and deletes nothing. The one action it offers is linking a lead to a client a person picks
  (`POST /data-review/leads/:id/link`, `crm.lead.write`), and that action is audited.

**Not done here, and why.** The remaining 120 id columns without a key are by design (polymorphic
`entityType`/`entityId`, logs that outlive what they name) or name the person who acted (`createdById` and
the like). Keying those changes who `removeUser` may delete, so it waits for the owner's word. The server's
flagged records (7 groups of same-named clients, 5 shared phones, 36 leads named like a client, 4 converted
leads without one, 1 unit whose manager left) are the owner's to resolve on the review page.

## ADR-137 — Every amount grouped by «,»; a calendar above every layer; a person picked from a list in a table

**Context.** The owner (2026-11-21): «هر بخشی که شامل اعداد مبلغ دار است، برای اعداد , بذار» and «تقویم زیر
سایر بخش ها میرود». The master engineering brief that followed (2026-12-12) adds that user-selection menus
«fail to open».

**Decision.**
- **Display.** `persianNumber` parts thousands by «,» (۴,۴۰۰,۰۰۰٫۵), which reads clearly at every size; the
  Persian «٬» from Hivamis task 10 was too faint. `formatCurrency` shows the full amount by default. It
  abbreviates («۴٫۳ میلیارد ریال») only when a caller passes `compact` on purpose. The server's texts follow:
  the estimate check and the budget alert give the exact amount through `pdf/fmt.num`, and two routing-rule
  descriptions read «۵,۰۰۰,۰۰۰,۰۰۰ ریال».
- **Entry.** `AmountInput` groups as the person types, takes Persian or Latin digits and a pasted «٬» or «,»,
  and sends the plain decimal string. No float and no commas are ever stored. Every money field uses it,
  form fields included; a cost impact keeps a leading minus.
- **The calendar** is drawn on the page's top layer through a portal, fixed beside its field. It opens below
  the field or above it, whichever has room, stays inside the window and follows the field when the page or a
  dialog scrolls. Dialogs sit at z-70 and toasts at z-80; the calendar is z-75. Choosing a day does not close
  the dialog it was opened from (`data-floating-layer`, honoured by `useDismissable`), and Escape closes the
  calendar alone.
- **Table fields.** A column is a field like any other. A «مسئول» column offered no list; it was a bare text
  box. Unit and record columns were the same, and a money column took ungrouped digits. Each column now gets
  the control the same field gets on its own. The table scrolls sideways instead of clipping, and the people
  picker lists only active people (`GET /users?active=true`).

**Not changed.** Values stored or exported keep their machine form: CSV and the accounting export are read by
programs, not people.

## ADR-138 — Two-way task statuses, co-assignees, one overdue reminder a day

**Context.** The master engineering brief (2026-12-12), Phase 10: tasks with several people on them,
statuses that let the person doing the work answer back («Clarification Required», «Reassigned»), and overdue
alerts that are never duplicated and respect the organisation's time zone.

**Decision.**
- **Statuses.** The task workflow gains `CLARIFICATION_REQUESTED` and `REASSIGNED`.
  - `request_clarification` comes from the assignee, with the question as its required reason. It is allowed
    from ASSIGNED, REASSIGNED, ACCEPTED and IN_PROGRESS, and pauses the acceptance clock.
  - `clarify` comes from whoever may assign tasks, with the answer as its required reason. It returns the task
    to ASSIGNED and resumes the clock.
  - `reassign` (`task.assign`, reason required) names a new active person who is not the current one. The task
    waits in REASSIGNED until that person accepts. The old acceptance clock stops and a new one starts in the
    new person's name.
  - The question, the answer and the reason for a handover are the moves' reasons, kept in the task's history.
    The brief's other names map onto states that already existed: New = CREATED, Submitted for Review =
    SUBMITTED/IN_QC, Completed = CLOSED. The database's state check is widened, never narrowed.
- **Co-assignees** (`task_members`; `GET/POST/DELETE /tasks/:id/members`). The one `assigneeId` stays
  accountable. Co-assignees see the task (ADR-127 reach), find it under «mine», in «کارهای من» and on the
  dashboard, and move it as their role allows. Only `task.assign` adds or removes one. Both changes are audited
  and the person added is notified. A closed or cancelled task takes no new co-assignee. Removing a person from
  the system removes their memberships, and the «added by» link is cleared rather than blocking the removal.
- **Overdue reminder** (`tasks/overdue.ts`). Each morning it counts each person's overdue open tasks, as
  assignee or co-assignee. A person who already got one since midnight in the organisation's own time zone is
  skipped, so a restarted or repeated job tells nobody twice.
- **Choosing a person.** The assignment dialog keeps the capacity-ranked suggestions and adds «یا هر همکار
  دیگری» from the active staff list, which applies when the right person is not among the suggestions.

## ADR-139 — Confidential files and who reads them

**Context.** The master engineering brief (2026-12-12), Phase 7: a document the uploader marks confidential is
read only by the people they choose. Every access is logged, and nothing about the file reaches anyone else.

**Decision.**
- `documents.confidential` (default false; no existing file changes) and `document_access` (document, person,
  who granted).
- **One gate.** `mayReadConfidential` sits inside `mayReadFile`, the gate every byte-serving route passes:
  download, preview, versions, the PDF bundle and note targets. A confidential file is read by its uploader,
  the people named, and the system administrator in their own right, never through a delegation. Anyone else
  gets the same 404 as for a file that is not there. A row marked confidential that carries no uploader is
  refused (default deny).
- **Everywhere else, absent.** The record's files card (`GET /documents`) runs each row through the gate.
  Every other query that lists or serves files leaves confidential ones out. That covers the venue, deployment
  project, client, contract, form, deliverable and annotation pages, QC, the brand library, client approvals,
  e-signature, PDF attachments, the client portal and stage-zero. A confidential file cannot be shown in the
  portal (`DOCUMENT_CONFIDENTIAL`), and making a file confidential takes it out of the portal. A chat file,
  QC evidence or a brand-library file cannot be confidential.
- **Choosing the readers.** On upload, `confidential=true` and `accessUserIds` (active people of the
  organisation). Afterwards, `GET/PUT /documents/:id/access` is answered only to the uploader and the system
  administrator. A change applies to every version of the file, and a new version inherits its predecessor's
  confidentiality and readers. Each change is audited with the reader list before and after.
- **Logged reads.** Every download is a `FILE_DOWNLOAD` event and every view a `FILE_VIEW` event (once per
  person, file and hour), as for every file. The anomaly scan already watches both.
- **Screen, per file** (the owner, 2026-12-12: «به ازای هر فایل پیوست قابل انتخاب باشد»).
  - Chosen files wait in a list before anything is sent, each with its own «محرمانه» box. Of ten files, two
    can be confidential. The colleagues chosen beneath the list go with the confidential ones.
  - The same list is used in the files card and in the note box. A note can carry an ordinary file and a
    confidential one: each person sees, in the note, the files they may read.
  - On their own files the uploader (or the administrator) sees a lock beside each one. It is closed and amber
    on a confidential file and open on any other, and it makes that one file confidential or changes its
    readers. Someone else's confidential file shows a plain lock.

## ADR-140 — Taking reports away, and the complete case report

**Context.** The master engineering brief (2026-12-12), Phase 6. §6.1 makes reporting an action of its own:
administrators decide who may take a report or an export, per role and per person, apart from who may read the
records, and record visibility still applies. §6.2 adds a complete case report: the whole history of one case
in PDF and Excel, taken as one consistent snapshot.

**Decision.**
- **`report.export`** («گرفتن گزارش و خروجی»), the 143rd permission. Every role that reads reports holds it by
  default, apart from the viewer. It is granted and revoked like any other: on the role editor, or per person
  with a `deny` or `grant` override.
- **No one loses it on upgrade.** A role grant an administrator saved before the split reached a server holds
  `report.export` wherever it held `report.read` (`SPLIT_PERMISSIONS`, `withSplitPermissions`). A grant saved
  after that moment says exactly what was chosen. The moment is the row in `permission_splits` (a new,
  additive table) that the server writes the first time it starts with the split. No stored grant is rewritten.
- **What it guards.** Dossiers and reports as PDF: the project, client, status, closure and executive reports
  and the new case report. Also the attachment bundle, the form CSV export, the metro report CSV and every
  site-data Excel export. A record's own printed form (a brief, proposal, contract, invoice, work order) is
  that record, not a report, and stays under its read permission. The screen hides each of these buttons
  (`IfExport`, the PDF kind map, the bundle button) from anyone without the permission, and the server
  refuses regardless.
- **The complete case report** (`/pdf/case-report/:id`, `/projects/:id/case-report.xlsx`; `project.read` and
  `report.export`; the project's visibility checked by the same hook as its page). Its twelve parts: lead and
  client; briefs and forms; every status change with who made it and why; tasks with owner, co-assignees,
  deadline, completion and delay; the assignment history; deadlines, delays and completion dates for
  milestones, deliverables and work orders; notes; communications (activities and portal messages); attached
  files; finance (only with `finance.read`); updates, change requests and revisions; and the activity log.
  - **One snapshot.** Everything is read inside one repeatable-read transaction, so the report shows the case
    at a single moment, however busy the system is.
  - **Only what the reader may see.** Money only with finance rights. Files pass the file gate, so a
    confidential file the reader is not named on is not listed, not counted in a note, and is named among the
    withheld parts. The cover page says which parts were left out.
  - **Readable by people.** The log says who did what, on which record, and when, in Persian: «ایجاد کرد»,
    «وضعیت را تغییر داد», «پروژه PRJ-000010». No action codes, ids, field keys or internal reasons appear.
    The audit table itself is unchanged and remains the technical log.
  - The workbook has a cover sheet and one right-to-left sheet per part, with dates as dates and amounts as
    numbers.
  - Each copy taken is an `EXPORT` audit event with its format and what was withheld.

**Consequences.**
- An administrator who saves a role without «گرفتن گزارش و خروجی» takes exports away from that role at once
  (`GRANTS_CHANGED`), while its people keep reading the same records.
- Tests:
  - `099-report-export` covers the default per role, the split before and after a saved grant, a per-person
    deny (refused PDF, Excel and bundle while the project still opens), the twelve parts, finance and
    confidential files left out for a reader without rights, both formats, the audit, and a project the
    reader cannot see.
  - The web tests cover the export button hidden from a reader without the permission.
- Follow-up (2026-12-13): on a reassignment the dialog no longer offers the person the task is with now,
  neither among the suggestions nor in «یا هر همکار دیگری». The server already refused that choice (ADR-138).

## ADR-141 — Confidential files read by a role, not only by named people

**Context.** The master engineering brief, Phase 7, asks for confidential documents to "support individual
user and role-based permissions". ADR-139 gave a confidential file only named people as readers.

**Decision.**
- `document_role_access` (document, role code, who granted; additive). A confidential file is read by its
  uploader, the people named, the holders of the roles named, and the system administrator.
- **Own right only.** A role counts only when its holder holds it in their own right. A role held through a
  delegation does not open the file, as with the system administrator (ADR-139).
- **Where roles are chosen.** On upload (`accessRoleCodes`, next to `accessUserIds`) and in
  `PUT /documents/:id/access` (`roleCodes`). A role must be one the code defines or one this organisation
  made. A new version keeps its predecessor's roles, and a change applies to every version of the file.
  Each change is audited with the roles before and after, beside the people.
- **On screen.** The reader list in the staged files, the note box and the lock editor shows «همهٔ دارندگان
  یک نقش» above the people.

**Consequences.**
- Someone who gains the role later reads the file; someone who loses the role stops reading it on their next
  request.
- Tests: `098-confidential-documents` covers a role named at upload, a role added afterwards, a new version,
  delegation refused, an unknown role, and roles on a non-confidential file. The web test checks both kinds
  of reader travel with the file.

## ADR-142 — A record's history in names, not keys and ids

**Context.** The master brief §6.3 asks for logs that ordinary users can read without technical identifiers.
The «تاریخچه» panel showed each field by its stored key (`accountOwnerId`), a person or record by its id, a
list or object as JSON, and some events by their code (`WAIVER_GRANTED`, `TRANSITION_BLOCKED`). Only the
project page had the panel.

**Decision.**
- **Names from the server.** `GET /history/:type/:id` and `/at` now return `names`: each id the changes, the
  details or the snapshot carry, mapped to what a person calls it. A person is named by their name, a client by
  its legal name, a project by «کد — نام», and so on (`src/audit/names.ts`). Ids are named only within the
  reader's organisation. An id that names nothing there stays unnamed, and the screen says «مورد حذف‌شده یا
  نامشخص», never the id.
- **Names on screen.** Every field the audit trail has been seen to carry has a Persian and an English name
  (`lib/field-labels.ts`), and a field with no name reads «سایر اطلاعات». Plumbing (`id`, `organizationId`,
  `updatedAt`, `authVersion`, the password hash and the like) is not shown. Amounts are grouped, flags read
  yes/no, and lists are joined. Every event uses the name the audit-trail screen gives it, and a workflow step
  uses its button's label.
- **The full record stays.** Nothing stored changes. Whoever holds `admin.audit` gets a «نمای فنی» switch in the
  same panel that shows the stored keys, ids and values as they are. The admin audit trail now shows states by
  label.
- **Everywhere.** The panel sits beside the workflow actions on the brief, proposal, opportunity, task, work
  order, change request and contract pages, as well as the project page.

**Consequences.** Tests: `100-readable-history` checks a person is named, and that another organisation's
person or a missing id is not. The web test checks no key, id or event code reaches an ordinary reader, and
that the audit role still sees them in the technical view.

## ADR-143 — A marketer or partner company added inside customer registration

**Context.** The master brief, Phase 14, asks that a marketing representative and a partner company can be
created during customer registration. Before this, a new partner company could be typed in the source step
and was added when the lead was saved. A new marketer meant leaving the form for the admin's list page,
which lost the half-filled form.

**Decision.**
- `ReferrerQuickAdd` sits under the list in the source step of «ثبت مشتری تازه», the new-lead dialog and the
  A01 lead form. It asks for the name, plus a phone for a marketer, then adds the person or company and picks
  it, with no change of page.
- If the name is already on the list (`REFERRER_EXISTS`), the existing entry is picked rather than added a
  second time. If the existing entry has been retired, the server's message says so.
- **Who may add which is unchanged.** A partner company can be added by anyone who registers leads
  (`crm.lead.write`). A marketer can be added only by the keeper of the marketer list (`admin.settings`),
  because a marketer may be owed a commission (Hivamis task 2). Everyone else is told to ask the system
  administrator. Each addition is audited as before.

**Consequences.** Tests: `lead-source` covers adding and picking a marketer, picking an existing name instead
of a duplicate, and offering nothing to a non-keeper. `referrer-in-form` covers the A01 form. If the owner
wants sellers to add marketers, the change is the one permission line in `POST /lead-referrers`.

## ADR-144 — Project progress bars read off the project's own tasks

**Context.** The master brief, Phase 16, asks for progress bars computed from real data. The project page
showed task progress only as a number, and that number counted cancelled tasks as unfinished. The projects
list showed only a count of tasks.

**Decision.**
- **One rule** (`src/projects/progress.ts`). A project's progress is its finished tasks (approved or closed)
  out of its tasks that are not cancelled. A cancelled task counts on neither side. Nothing is typed in, and
  nothing is stored, so the bar cannot drift from the work.
- **Projects list.** Each row gets a «پیشرفت» bar, worked out for the whole page in one grouped query (the new
  `decorateList` hook in `registerCrud`), labelled «۷۵٪ — ۳ از ۴». A project with no tasks reads «بدون وظیفه»
  rather than 0%.
- **Project page.** The «پیشرفت وظایف» tile uses the same rule, and a bar sits under the tiles.
- The bars that already existed (budget used, brief completeness, utilisation, SLA compliance, revenue
  recognition, change-impact assessment) were already computed from records and are unchanged.

**Consequences.** The project page's percentage can go up for a project with cancelled tasks, because those
tasks no longer count as unfinished. Tests: `101-project-progress` covers the rule, and that the list and the
page agree on a project with a cancelled task. The web test `project-progress` checks the bar and the no-task
case.

## ADR-145 — Invoice and proforma numbers given by the server, never twice

**Context.** The master brief, Phase 13, asks for invoice and proforma numbers that are safe when two people
issue at the same moment, follow a prefix and financial-year convention, and keep the numbers already used.
Until now the number was typed in by hand and nothing checked it: two invoices could carry the same number.
The numbers brought in from Mizito read like «F-1404-118».

**Decision.**
- **The number may be left empty** on «صدور سند مالی» and on media billing. The server then gives
  «پیشوند-سال مالی-ردیف»: «F-1405-119» for an invoice and «PF-1405-7» for a proforma. The financial year is the
  Jalali year of the issue date in Tehran, so it turns at Nowruz. The organisation can set its own prefix per
  kind in `settings.invoiceNumberPrefix`, for example `{ "INVOICE": "HV" }`. The default is F / PF, the shape
  the owner's numbers already have.
- **Existing numbers are kept.** No number is rewritten. The sequence continues after the highest number of
  that shape already used in that year, whether it was typed in or imported, so it never hands out a number
  that is already taken.
- **Safe when two people issue at once.** Each number is decided inside the transaction that writes the
  invoice, under a Postgres transaction lock for that organisation and kind (`pg_advisory_xact_lock`). The
  counter row in `counters` advances under the same lock. Six simultaneous issues get six different numbers in
  a row.
- **A typed number must be free.** A number typed on creation or changed on edit is refused with 409
  `INVOICE_NUMBER_TAKEN` if another document of the same kind already has it. The message names that document.
  An invoice and a proforma are separate sequences, so the same number may appear once on each.
- **The form shows the next number** (`GET /invoices/next-number?kind=&issueDate=`) as the field's placeholder
  and hint: «خالی بگذارید تا «F-1405-120» داده شود.». This preview reserves nothing. The number actually given
  is decided when the invoice is saved.
- No database unique index is added. Production data was checked: it holds a single proforma and no duplicate
  numbers. The check runs under the lock instead, so imported historical data that may hold old duplicates
  stays loadable, and nothing in the database is changed.

**Consequences.** Typing a number still works exactly as before, unless that number is already in use. Tests:
`102-invoice-numbering` covers the financial year at Nowruz, the prefix setting, continuing after a number
brought in from elsewhere, that the preview reserves nothing, the separate proforma sequence, six simultaneous
issues, and the 409 on creation and on edit.

## ADR-146 — Every list filters on its own fields, on the server, and filters can be saved

**Context.** The master brief, Phase 12, asks for comprehensive filtering across modules. It lists:
- text search, exact and partial match, and multi-select;
- date, number and financial ranges;
- status, person, department, client, project, deadline and priority filters.

The brief requires that the filters combine, respect access, keep sorting and paging correct, and persist
during navigation. It asks for saved filters where the architecture allows, and for no client-side filtering
of large sets. Until now each list had a free-text search and one or two hand-made dropdowns.

**Decision.**
- **The fields come from the model** (`src/lib/filters.ts`). Every list built on `registerCrud` filters on its
  model's own fields, read off Prisma's description of the schema, so a field added later is filterable without
  more code. The following are left out:
  - keys and housekeeping (ids, the organisation, deletion marks);
  - anything secret-shaped (hashes, tokens, passwords);
  - JSON blobs.
  A list can keep a field out with `filterDeny`.
- **The query language**, beside `q`, `sort` and `order`:
  - `f.<field>=…` is a partial match on text, ignoring case;
  - `f.<field>.eq=…` is an exact match;
  - a comma list picks any of several values: states, kinds, people, clients, projects;
  - `f.<field>.from` and `.to` give date and number ranges (a bare day is that day in Tehran, to its end);
  - `f.<field>.empty=true|false` asks for a blank or a filled field;
  - `f.<person>.departmentId` filters by the department of the person in that field.
  Every filter must hold. An unknown filter or an ill-formed value is refused with 400 (`FILTER_UNKNOWN`,
  `FILTER_INVALID`) rather than silently ignored.
- **Filters only narrow.** They are added to the list's organisation and visibility conditions (ADR-127), never
  in place of them. Each list also offers `/<list>/filter-fields`, which describes its filters, and
  `/<list>/filter-options`, the choices for a pick-from-list filter. Those choices are only the values found on
  the reader's own rows of that list, named as people read them (ADR-142). A filter never reveals a client,
  person or project that the list would not show.
- **Sorting and paging.** A list sorts on any plain field it filters on. The id breaks ties, so a page never
  repeats or skips a row when many rows share the sorted value.
- **Indexes.** The lists already had indexes on organisation and state, project, client and assignee. Added:
  - tasks by deadline;
  - projects by account owner;
  - leads and opportunities by owner.
- **On screen** (`ListFilters`, in the shared `EntityList`, on every list whose server offers filters):
  - leads, opportunities, clients and briefs;
  - proposals, projects and contracts;
  - work orders, change requests and suppliers.
  «فیلتر پیشرفته» opens a panel where the reader adds a filter by its field name. Each kind of field gets its
  own control:
  - text: contains, or exactly equal;
  - several of a list: checkboxes, with a search box for long lists;
  - dates: from and to on the Jalali calendar;
  - amounts: from and to, with thousands separators;
  - yes or no;
  - «خالی باشد», for a field that may be blank.
  The panel also sets the sort and has a «پاک کردن همهٔ فیلترها» button. The filters stay while the person
  moves around (kept for the browser tab), and the button shows how many are in use.
- **Saved filters** (`saved_filters`). A filter set can be saved under a name, for oneself or for all
  colleagues. It is stored as its query string and checked against the list's own filters when saved. A shared
  filter only narrows, so each colleague who applies it sees only their own rows. It is removed by its maker,
  and a shared one also by the system administrator. A person's saved filters go with them when they are
  removed.

**Consequences.** One migration adds one table and four indexes; nothing existing changes. **Custom fields:**
the system has no user-defined custom fields, so there were none to filter. If they are added, the same
filter language takes them. Lists not built on `registerCrud` keep the filters they had: invoices, bookings, the venues database
and others. The tasks list («وظایف») has the panel, since it is built on `registerCrud`. The «کارهای من» queue is a
board of its own and keeps its own sorting. (Corrected after ADR-147: an earlier wording said the tasks page
lacked the panel.) Tests: `103-filters` covers the following:
- the fields offered, with nothing secret;
- several states, number and date ranges, partial and exact text, a person, "has none" and a department,
  together;
- sorting and paging without repeats;
- unknown and ill-formed filters refused;
- a sales rep's filters and choices kept to their own leads;
- saved filters: shared, duplicate name, refused content, and removal by the maker only.

The web test `list-filters` covers picking, persistence, clearing and saving.

## ADR-147 — Latest project updates, and a daily summary shown once per day

**Context.** The master brief, Phase 15, asks for a «Latest Project Updates» section for account managers and
users with full access. It should show:
- new and recently updated projects, version changes and updated documents;
- workflow changes, newly assigned tasks, comments and deadline changes;
- other significant events.

It also asks for a daily summary popup. The popup appears right after signing in, once per person per day, and
not again after a refresh. It must respect access, let the person open the full details, have preferences
they can set, and track what was shown on the server, not in the browser.

**Decision.**
- **One feed, read off the audit trail** (`src/projects/updates.ts`). No second record of events is kept: the
  updates are the audit events of projects and of their tasks, work orders, deliverables, revisions, change
  requests, meetings, quality reviews, files and comments. Each event is tied to its project and sorted into a
  kind:
  - «پروژهٔ تازه»: the project was created;
  - «ویرایش پروژه»: the project's own fields changed;
  - «تغییر مرحله»: a workflow move, with its from and to states;
  - «وظیفهٔ سپرده‌شده»: a task moved to «تخصیص‌یافته»; the item names whom it is with;
  - «فایل تازه»;
  - «نسخهٔ تازه»: a file's later version, a revision, or a deliverable's version;
  - «دیدگاه»;
  - «تغییر مهلت»: any due, end or start date, with old and new dates;
  - «سایر تغییرها».
- **Access.** An event is shown only if its project is one the reader may see (ADR-127). A confidential file is
  shown only to those who may read it (ADR-139/141). Reads (downloads, views, exports) are not changes, so they
  are left out. The reader's own actions are left out unless they ask for them («کارهای خودم هم باشد»). An
  account manager therefore sees their projects, and a person with full access sees all of them.
- **The page** `/project-updates` («آخرین به‌روزرسانی‌ها» in the sidebar, under «اجرا و کنترل», for whoever
  reads projects) shows the last 24 hours, 7 days or 30 days, grouped by day. It filters by kind and shows the
  count for each kind. Every update reads as a sentence in names: no codes, keys or ids (ADR-142). Each one links
  to its record and its project.
- **The daily summary** (the window replaced by ADR-152's news of the system; the page stays). After signing in,
  the app asks `GET /me/daily-summary`. The summary is due if all of
  these hold:
  - the person reads projects;
  - they have not turned the summary off;
  - something has happened since their last summary (at most a week back, at least the last day);
  - today's summary has not been shown yet.

  If it is due, a window shows the count for each kind and the latest eight updates, with «دیدن همهٔ
  به‌روزرسانی‌ها». As soon as the window is on the screen, `POST /me/daily-summary/seen` records it in
  `daily_summaries`, one row per person per Tehran day. A refresh, another tab, another device or a second
  sign-in that day does not show it again.
- **Preferences** (`user_preferences`, on «صفحهٔ من» → «خلاصهٔ روزانهٔ پروژه‌ها»). A person can turn the summary
  off, or keep only some kinds. At least one kind is kept while it is on.

**Consequences.** One migration adds two tables; nothing existing changes, and a person's rows go with them when
they are removed. The feed reads up to 3,000 audit events of the period, which is enough for this
organisation's size; a much larger one would need an index on time and type, or a stored feed. Tests:
`104-project-updates` covers the following:
- a deadline change and a task assignment, told in names;
- a project the reader is kept out of, a confidential file and a download, all left out;
- full access seeing everything, and filtering by kind;
- the summary due once, then not again after it was shown, even after a second sign-in;
- preferences off, or only some kinds.

The web test `daily-summary` covers that the summary is shown once and recorded, that nothing shows when it
is not due, and the sentences.

## ADR-148 — A brief is completed on one form

**Context.** The master brief, Phase 11, describes a usability problem with the first brief form:
- someone completes the first form and moves on, yet the record is still marked incomplete;
- more fields then appear on another page, and those fields differ from the form's.

It asks for a fix at the level of the architecture: one form holding every field, required fields marked, the
same validation in the browser and on the server, an exact list of what is missing, saving that keeps
everything, editing when authorised, progress that depends on real completeness, and no duplicate or differing
versions of the same fields.

An audit of how a brief is made and completed found four causes:
- **A stale score.** The score and the list of what is missing were worked out only by the forms engine and by
  a separate `/briefs/:id/recalculate` call. No page made that call. So a brief made in «مسیر فروش»
  (`POST /briefs`) kept a score of 0 and an empty missing list, and a brief edited later kept whatever it had
  been made with. Account's approval check read the fields live, so the brief could be approved while its
  page still said «ناقص».
- **Two brief forms that differ.** A04 «فرم Brief فروش» asked for ten fields. N129 «فرم Brief پروژه جدید» asked
  for six and left out «مخاطب هدف», which approval requires, so a brief made through N129 could never be
  complete from that form.
- **A third set of fields.** The «مسیر فروش» form had seven of the ten fields, with no required marks.
- **Nowhere to complete it.** The brief's own page had no edit, so a brief could not be completed where it was
  shown as incomplete.

**Decision.**
- **One definition** (`packages/contracts/src/brief.ts`). `BRIEF_FIELDS` lists the brief's ten fields, each
  with its name, the plain question the form asks, its kind, and whether approval requires it. The six that
  Doc_H control point A requires are required. `briefCompleteness` gives the score, the missing names and
  the missing keys. The server, Account's approval check, both forms and every page read this one rule.
- **Both brief forms** are built from it (`BRIEF_FORM_FIELDS`), so A04 and N129 ask for the same fields with
  the same required marks. This changes them in two ways: N129 gains the four fields it lacked, and A04 no
  longer requires «واحدهای احتمالی درگیر», which approval never required.
- **Scored on every save.** `POST` and `PATCH /briefs` work out the score, the missing list and the quality
  score from the fields as they stand. `/recalculate` stays, for older callers.
- **One form in the web** (`components/BriefForm.tsx`):
  - it makes a brief in «مسیر فروش» and completes or edits it on the brief page («تکمیل بریف»), in place;
  - it shows all ten fields, with the required ones marked;
  - as the person types, a line says which required fields are still empty, or that all are filled;
  - a field cleared on an edit is saved as cleared, and everything else is kept as entered.

  The brief page and the account journey name what is missing from the fields live, by the same rule.
- **Who may edit.** The brief's writers (`brief.write`) edit it until Account approves it. After approval,
  only those who may edit any record do (`record.edit_all`, the system administrator; ADR-134). Anyone else
  gets 409 `BRIEF_LOCKED` with a plain message. Every edit is in the record's history.
- **Existing briefs.** Migration `20261213160000_brief_completeness` works out the stored score and missing
  list of every brief again, by the same rule, written in SQL. It writes only those two derived columns, and
  only where they differ; no field a person entered is touched. The upgrade takes its backup before the
  migration.

**Consequences.** Progress still depends on the real completeness: Account's approval refuses a brief that
lacks a required field (`brief.isComplete`, unchanged). Submitting an incomplete brief to Account is still
allowed: Account checks it, and returns it with a reason (Doc_H cycle 1).

Tests:
- `105-brief-completion`:
  - every brief form asks for every field, required as the rule requires;
  - a brief is scored when made and on every edit;
  - a required field emptied is named as missing again, while the other fields stay;
  - an approved brief is refused to its writers and edited by Account.
- the web test `brief-form`: every field is on the one form, the missing line follows the typing, and the whole
  brief is saved in place.
- The account-journey test now expects the field's real name, «بودجه تقریبی».

## ADR-149 — Account monitoring: the work in one's projects, live, and asking for news

**Context.** The master brief, Phase 9, asks for an operational monitoring page for the account team.
Account managers and authorised supervisors must be able to see projects, tasks, workflow stages, assigned
employees, progress, pending actions, delays, recent updates and outstanding issues. They must be able to
follow up with any employee about a task in real time. The page needs:
- live status without a full page refresh;
- a view of each employee's work;
- follow-up comments;
- requests for an update;
- assignment and reassignment by permission;
- notifications when a status changes or an update is requested.

It should use the existing real-time infrastructure and add none that is not needed.

What existed: the live stream (roadmap #39, database triggers to SSE, the web re-reading the queries on
screen), task notes (audit F-7), reassignment and clarification (ADR-138), progress (ADR-144) and the updates
feed (ADR-147). What was missing: one page bringing the work together, a way to ask the person on a task for
news, and a notice to the account manager when work in their project stops, asks something or ends.

**Decision.**
- **The page** `/account-monitor` («پایش اکانت», under «اجرا و کنترل») is for those who hand out work
  (`task.assign`: account, PMO, unit managers and the full-access roles). Each sees what their visibility
  allows (ADR-127), so an account manager sees their own projects and a supervisor sees all.
  - It shows every open task with whom it is with, its state, its deadline and when anyone last did anything
    on it (a move, an edit or a note). Late tasks come first, then held-up ones (blocked, a question asked, to
    be redone), then quiet ones (nothing for three days).
  - Counters pick out what is late, held up, quiet, awaiting an answer, waiting for review or unassigned.
  - It lists each project's progress with its open, late and held-up counts and its end date.
  - It lists colleagues with their counts. Picking a person or a project narrows the page to them; that is
    the per-employee view.
  - The page reads again whenever the database announces a move (the live stream). A request asked or
    answered is a notification, and that re-reads the page too. A badge says whether the page is live or
    falling back to polling.
- **Following up, from each row:**
  - «درخواست به‌روزرسانی» with an optional message;
  - «یادداشت», a note on the task;
  - the task's own reassign, assign and clarify moves, under the same permissions as on the task page.
- **Requests for news** (`task_update_requests`, `POST /tasks/:id/request-update`):
  - The task's assignee and those who share it are told at once (`TASK_UPDATE_REQUESTED`). The asker's
    message, if there is one, also stays on the task as a note. The history shows «درخواست به‌روزرسانی».
  - A request is answered when the person doing the work writes a note on the task, or when the task moves.
    The asker is told (`TASK_UPDATE_ANSWERED`).
  - The same person cannot ask again on the same task within 30 minutes while unanswered (409); a closed
    or unassigned task is refused with a plain reason.
  - It is stored on the server, so who is still waiting does not depend on any browser.
- **Notices of moves.** The project's account manager is told (`TASK_STATE_CHANGED`) when a task in their
  project is handed in, blocked, asks a question, is approved, closed or cancelled, unless they made the move.
  The steps in between (accepted, started) are on the page and in the updates feed (ADR-147), not in
  anyone's notifications.

**Consequences.** One migration adds one table; nothing existing changes. Requests are history (who asked
whom), so removing a person keeps their name on them, and a «fresh start» clears them with the tasks.

**Measured, then corrected (same day).** On the performance dataset (20,003 tasks in 402 open projects) the
first version showed 2,383 open tasks of 16,002: it read at most 3,000 tasks, closed ones included, and 300
projects. Narrowed to one person, it also counted a project's progress from that person's tasks only. Now:
- progress is the project's, from `progressOf` (ADR-144), whoever the page is narrowed to;
- every open task is read without its title, so the counts are exact, and titles are read only for the 300
  rows shown;
- last activity is grouped in the database;
- the ceilings (500 open projects, 20,000 open tasks) are far above any real agency's open work. Past them
  the API says `limited` and the page says so.

At 16,002 open tasks it answers in about 200 ms (docs/performance.md).

Tests:
- `106-account-monitor`:
  - the page shows the account manager's late task and its person, narrows to one person, and is refused to
    those who do not hand out work;
  - a request tells the assignee and keeps the message as a note; a repeat is refused; those who do not hand
    out work cannot ask;
  - a note from the assignee answers it and tells the asker;
  - a move answers it too; the account manager is told of a block, but not of an acceptance.
- the web test `account-monitor`: the rows, the late-only counter, and asking for news.

## ADR-150 — «سوابق من»: each person's own record of work

**Context.** The master brief, Phase 8, asks that every user can see their own past work and records, as their
permissions allow. That means:
- notes, uploaded files, finished tasks and assigned tasks;
- projects taken part in, past workflow stages, comments, changes made and past assignments.

Nothing may be removed or overwritten when assignments or project statuses change.

What existed:
- history kept, never deleted: the audit trail and workflow transitions (ADR-100, ADR-132);
- each record's own history panel (ADR-142);
- «کارهای من», which shows only what is open now.

What was missing:
- one place showing a person's work across all records;
- any trace of past assignments. A reassignment's audit row recorded only the state, so once a task went
  to someone else, nothing said it had ever been theirs.

**Decision.**
- **The page** `/my-history` («سوابق من», under «کار من», open to everyone signed in) has five sections.
  Each is a page of 25, newest first, and the counts sit above them.
  - *Tasks:* all, open, finished, or handed on. Each says the person's part: the one responsible, sharing
    it, or handed to someone else (with when, and who has it now).
  - *Projects:* the person's projects, with their part: the project's account, how many tasks, or took
    part.
  - *Notes:* the person's notes, each with the name of the record it is on.
  - *Files:* the files they uploaded.
  - *Changes and steps:* every create, edit, delete, approval and workflow step, with the record's name,
    the fields touched (names only; the values stay in the record's own history, under its own rules), the
    move from state to state, and the reason.
- **Read, not copied.** Everything comes off the records and the audit trail, so nothing is kept twice and
  nothing can drift.
- **Who had it.** A workflow move that changes a record's `assigneeId` or `ownerId` now records both in its
  audit row: `before` holds who had it, `after` who has it. «سپرده‌شده به دیگری» reads those rows. Past
  assignments made before this change by a move, not an edit, cannot be recovered. Edits already recorded
  the old value.
- **According to permissions.**
  - Each item is shown as the reader may see it today (ADR-127), by the record's read permission and reach.
  - An item on a record now out of reach is still listed and counted, by when, and with no title, words,
    name or link. Example: a task handed on that the person no longer sees, or a note on it.
  - A file goes through the same gate as a download (`mayReadFile`).
- **Whose.** One's own by default. A colleague's (`?for=`) is read by those who already see that colleague's
  records: their unit's manager, and those who see everything. Otherwise 403.

**Consequences.** No migration and no new table. One question for the owner: should a person keep opening
a task once it has been handed on? Today they may not, and the page lists it by date only. Allowing it is a
one-line change to the task visibility rule.

Tests:
- `107-my-history`:
  - the open task and its note by name;
  - the reassignment's audit row holds both people;
  - the handed-on task is listed by date without its title, and the note on it is listed without its words;
  - the chief executive reads the designer's history in full;
  - the steps show from and to states;
  - another person's history is refused, and an unknown section is a 400.
- the web test `my-history`: the counts, the masked row, the steps filter.

## ADR-151 — The invoices, meeting-bookings and metro-bookings lists filter like every other list

**Context.** ADR-146 gave every list registered through `registerCrud` server-side filters on its own fields,
saved filters included. Three lists have routes of their own and kept only their earlier filters: invoices
(`/invoices`), meeting bookings (`/bookings`) and metro bookings (`/metro/bookings`). The master brief's report
named this as remaining work.

**Decision.**
- The two filter endpoints move out of `registerCrud` into `registerListFilters` (`src/lib/list-filters.ts`),
  with `LIST_FILTERS`. `registerCrud` uses it unchanged; a list with its own route calls it with its model, its
  read permission and the rows the reader may see (`base`), and adds `filterWhere(fields, req.query)` to its own
  `where`.
- The rows a filter choice is drawn from are the list's own:
  - **invoices**: the organisation's, narrowed to the reader's reach (ADR-127), under `finance.read`;
  - **meeting bookings**: what the reader may see (`visibleWhere`), under `meeting.book`;
  - **metro bookings**: the organisation's, under `metro.read`.
- Every earlier quick filter (state, kind, client, line, dates) stays, and the new filters are added to it
  with AND. A filter narrows what a reader sees; it never widens it. Saved filters work on all three, because
  the lists are in `LIST_FILTERS`.
- **On screen.** The meeting bookings page uses the shared list, so its «فیلتر پیشرفته» button appears by
  itself. The finance page's invoices card and the metro bookings page get `AdvancedFilters`: the same button
  and panel as every other list.
- **Field names.** Invoice and metro fields were given names (number, issue date, subtotal, tax, total, paid,
  client name, start and end dates, amount). A field without a name is not offered. Total, subtotal and amount
  are shown grouped as money.

**Consequences.** Every list in the system now filters on the server. The «کارهای من» queue gathers several
kinds of record in one list, so it has no single model to filter by; its own tabs and search stay as they are.

## ADR-152 — The release registry, and the daily window of the system's own news

**Context.** The owner asked for the latest system updates to open as a window once a day, and said which
updates are meant: changes to the system itself, not the news of projects. The page «به‌روزرسانی‌ها»
(ADR-147) stays as it is.

**Decision.**
- **What a release says** is written in `packages/contracts/src/releases.ts`, in three languages, as part of the
  same commit as the work: version, title, summary, features, changes, fixes, modules. A line may name the
  permission it belongs to, so a reader is never told of a page they cannot open.
- **That a release was deployed** is recorded by the running system (`release_deployments`): a row opens when
  the build starts, and closes as `SUCCEEDED` only once it has migrated, started and reached the database. A
  build that never got there is marked `FAILED` by the next one and is never shown. Releases from before the
  registry are dated from the server's own `system_upgrades`; a release it never ran is not listed.
- **The page** `/system-updates` shows the latest three apart from the rest, each with its full notes, under the
  permission `system.updates`.
- **The window** opens after sign-in, once per person per day in the organisation's time zone. The day is kept
  on the server, so a refresh, another tab or another device does not open it again. It can be closed, opens the
  full notes, and can be turned off by the person. It replaces ADR-147's daily summary window.

**Consequences.** Every release adds an entry to `releases.ts`; without one, the deployment is recorded under
the latest entry as a corrected build.

Tests: `104-project-updates`, `109-system-updates`; web `system-notice`, `project-updates`.

## ADR-153 — Task accountability: who saw, took on, did and checked each task

**Context.** The state of a task did not say whether the person had seen it. «سپرده‌شده» covered both «not yet
opened» and «read and left».

**Decision.**
- **One append-only record**, `task_events`, written by database triggers from the facts the system already
  logs: the task's creation, its transitions, audited edits of its deadline or holder, and its notes. No route
  can forget to write it. The database refuses to change, delete or truncate a row; a task's deletion leaves its
  record in place. Times are the server's.
- **Seen is not accepted.** The first view is recorded when the task's own page is in front of its holder, never
  by a list or a background read. Accepting, declining with a reason and asking for clarification are the
  person's own acts. `decline` is a new move of the task workflow.
- **What was already known was carried in** from the same tables with its own times. Views were not recorded
  before, so for earlier work the system says «unknown», not «not seen».
- **One calculation.** Stage, waiting, work, review and delay are worked out in `tasks/accountability.ts`; the
  page, the case report (sections 13 and 14), the PDF, the workbook and the performance report all read it.
- **Speaking up.** Nine rules (`task_notice_rules`), edited by the administrator: five count working hours on the
  organisation's calendar, four answer to an event. Each notice is claimed in `task_notices_sent` before it is
  sent, so a restart or a second server sends nothing twice; a late run sends only the latest step. Nobody is
  asked to chase themselves.
- **Who sees it.** `/task-accountability` needs `task.monitor`, and shows only tasks within the reader's reach
  (ADR-127). Taking the report needs `report.export` too, and each copy is logged.

**Consequences.** Permissions are 145, task moves 134 in all workflows. Comments count as «written», and their
words stay in the note under its own rules.

Tests: `110-task-accountability`; web `task-accountability`.

## ADR-154 — French, the whole way through

**Context.** The owner asked for French as a full language, not a name in the language menu.

**Decision.**
- Persian stays the source. French has its own catalogues beside English (`packages/contracts/i18n/fr.json`,
  `apps/web/src/i18n/fr.json`). `tests/029-english` and the web's `french.test` fail on a missing phrase, a lost
  placeholder or Persian left in a French sentence.
- `fr-FR` dates, numbers and currency, its plural rules, and left-to-right layout. The choice is kept on the
  person's account (`users.locale`).
- **Switching keeps the work in hand**: what is typed, the filters and the place on the page are carried across
  (`apps/web/src/lib/carry.ts`).
- **Documents** (PDF, Excel) come in the language of the request, through one document locale.
- **What leaves the app** — mail, a phone's notices, the messenger — is written in the language its reader keeps
  on their account, not the sender's. Notices are stored in Persian and translated as they go out.

**Not translated.** What people typed themselves; invoices on the two companies' own forms (ADR-125); the
client's approval certificate, which is evidence and keeps the language it was issued in; and the weekly status
mail to a client, who has no language of their own on record (from the portal, the same report comes in the
language the client reads the portal in).


## ADR-155 — Patched dependencies and limits at the edge

**Context.** Security mission 2026-12-19. `pnpm audit --prod` found 28 advisories (5 high, 18 moderate, 5 low).
The containers ran with default privileges, and the web proxy put no limit on request rate or size.

**Decision.**
- **Dependencies.** Upgraded directly: fastify 5.12.10, nodemailer 10.6.8, react-router-dom 7.18.8. Patched
  versions are forced through pnpm overrides for fast-uri, semver, glob, minimatch, unzipper, uuid and effect.
  That leaves 2 advisories, both accepted for now:
  - zod 3: memory exhaustion on oversized collections. There is no patched 3.x; moving to zod 4 is its own
    project. The 2 MB body limit bounds it.
  - glob 7 inside exceljs → archiver-utils: the affected function is never called.
- **Edge (nginx).**
  - 60 requests/s per address on `/api/` (burst 300).
  - 2/s (burst 20) on the sign-in routes, with a 1 MB body limit there.
  - 200 connections per address; 429 for every limit.
  - Short header and body timeouts; `server_tokens off`.
- **Containers.** `no-new-privileges` and a `pids_limit` on every service.

**Rollback.** `git revert 248bc4b`, then `infrastructure/hivamis upgrade`.

## ADR-156 — The shield: an automatic, temporary response to hostile anonymous traffic

**Context.** The mission asks for active defence and automated incident response. The anomaly scan (ADR-033,
`security/anomalies.ts`) runs every 15 minutes and only raises alerts.

**Decision.** `apps/api/src/security/shield.ts`, a hook on every request:
- **Scoring.** Each anonymous address gets points in a five-minute window:
  - 10 for a request carrying an attack signature: path traversal, a system file, script or SQL or template
    injection, a probe for another stack's admin pages;
  - 2 for a 403; 1 for a 401; 1 for a 404 under `/api/`.
- **Blocking.** At 120 points the address is blocked for 15 minutes. Each repeat within 24 hours doubles the
  block, up to 24 hours. The decision is taken in memory at once; the block is written to `ip_blocks`
  afterwards.
- **Who is never blocked.**
  - A request with a valid sign-in, so a colleague behind the office's shared address keeps working.
  - Loopback addresses, and anything listed in `SECURITY_ALLOWLIST`.
- **A signed-in person sending attack signatures** is never blocked. Instead a `SUSPICIOUS_INPUT` alert is raised
  (the account may be in someone else's hands).
- **What a block produces.**
  - An `AUTO_BLOCK` alert (HIGH) and an audit row `SECURITY_AUTO_RESPONSE`.
  - A notice to everyone holding `admin.audit`.
- **Lifting a block.** An administrator lifts it from the security page, with a reason, which is audited as
  `SECURITY_BLOCK_LIFTED`.
- **Modes (`SHIELD_MODE`).**
  - `enforce`: the default in production.
  - `monitor`: records and alerts without blocking, at most once an hour per address. The default elsewhere.
  - `off`.
- **No hack-back.** The shield refuses and records; it never answers an attacker in kind.

Tests: `111-shield`.

## ADR-157 — Two-step sign-in with an authenticator app

**Context.** The mission asks for MFA on privileged accounts. Every way in (password, mobile code, Google,
Telegram) ends in `issueSession`.

**Decision.**
- **Codes.** RFC 6238 time-based codes: HMAC-SHA1, 30-second steps, 6 digits, one step of clock drift allowed.
  They work in every authenticator app. Implemented on `node:crypto` only (`auth/totp.ts`).
- **Storing the secret.** Each secret is sealed with AES-256-GCM. The key is `MFA_KEY` when set, otherwise derived
  by HKDF from `JWT_SECRET`, so a copy of the database alone does not reveal it.
- **Codes work once.** `lastStep` is advanced with a conditional update, so two simultaneous uses of one code
  cannot both win.
- **Recovery codes.** Ten, shown once and stored only as SHA-256 hashes. Each is spent on use.
- **The gate.** When it is on, `issueSession` returns `{ mfaRequired, mfaToken }`: no session and no cookie. The
  challenge is random, lives 5 minutes and allows 5 tries. Wrong codes also count against the sign-in throttle.
  `/auth/mfa/verify` completes the sign-in, and the audit row records `password+totp` (or `+recovery`).
  Google and Telegram hand the challenge to the sign-in page through session storage, never through the address.
- **Turning it on and off.**
  - Each person turns it on from their own page. The page presses administrators to do so.
  - Turning it off needs the password and a code.
  - An administrator (`admin.users`) can turn it off for someone who lost their phone, with a reason; this is
    audited as `MFA_RESET`.
- **Not enforced by the system yet.** Forcing it on every administrator could lock the only administrator out on
  a day without a phone. That is the owner's call, once their own account has it on.

Tests: `112-mfa`; web `mfa`.

## ADR-158 — Sealed backups, and a backup known to restore

**Context.** On the server, backups existed only from upgrades: unencrypted, on the same disk, never restored to
check them, and with no schedule.

**Decision.**
- **Sealing.** `infrastructure/hivamis backup` seals both files with AES-256 (gpg symmetric, with its integrity
  check) when `BACKUP_KEY_FILE` names a passphrase file. The plain copy is removed. A `hiva-sums-*.sha256` list
  sits beside the files, and backups are written with `umask 077`.
- **`backup-verify [FILE]`.**
  - Checks the SHA-256 list and opens the files.
  - Restores the database into a scratch database, `hiva_verify`, beside the live one. The live one is never
    the target.
  - Compares tables, people and audit rows with the live database, reads the files archive through, and drops
    the scratch database.
  - Reports how long the restore took, which is the restore time to plan on.
  - A wrong passphrase or a changed file refuses. Nothing opened, and no scratch database, is left behind.
- **`restore`.** Takes sealed files too. It opens them before stopping anything, so a wrong passphrase leaves the
  application running.
- **The schedule.** Installing a schedule is the owner's step: a crontab line on the server, see
  docs/operations.md. The same goes for an off-machine copy; nothing is sent anywhere by this code.

Tested for real against a local database copy, with a stand-in for `docker`:
- sealed backup → verify: 177 tables, 19 people and 1,539 audit rows matched; restore took 1 s;
- a changed byte, and a wrong key, were both refused;
- a sealed restore brought the 19 people back;
- nothing was left behind in any case.

Test: `036-tenancy` (dry run).

## ADR-159 — The API's own database role, not a superuser

**Context.** The API connected to Postgres as the image's bootstrap role, which is a superuser (audit V12). No
injection path is known, but a superuser can, among other things, run programs on the database server
(`COPY … TO PROGRAM`).

**Decision.** `infrastructure/hivamis db-role --yes` makes the change:
- **Order.** A backup first.
- **The role.** It makes `hiva_app`: LOGIN, but NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and
  NOBYPASSRLS. The password is 24 random bytes in hex, written to `.env`.
- **Ownership.** It makes `hiva_app` the owner of the database, the `public` schema and every table, view,
  sequence, enum and function in it. Objects belonging to extensions stay where they are.
- **Restart.** It restarts the API. The compose file now uses `POSTGRES_APP_USER` when set, and falls back to the
  bootstrap role otherwise.
- **After a restore.** `restore` gives the restored objects back to the API's role.
- **Backups.** These still connect as the bootstrap role, unchanged.
- **Rollback.** Empty `POSTGRES_APP_USER` in `.env`, then `docker compose up -d api`. The bootstrap superuser can
  still reach everything, so going back needs no ownership change.

Tested on a local copy of the test database:
- all 177 tables moved to `hiva_app`;
- two pending migrations then ran **as** `hiva_app`, creating tables it owns;
- the API started as `hiva_app`, and sign-in, reads and a write all worked;
- `COPY … TO PROGRAM` was refused ("permission denied");
- the test database and role were removed afterwards.

Test: `036-tenancy` (dry run). On the server it runs only with the owner's go-ahead, as part of a deployment.

**Run on the server 2026-12-19, at the owner's yes.** The first run covered only `public`. The job queue keeps its
tables in its own schema, `pgboss`, so pg-boss had no rights there and background jobs stopped from 10:48 to
10:58 UTC.
- **Fix.** Every application schema is now covered. The script was tested on a copy of the server's data with
  jobs on: 6 jobs created, no errors.
- **A second problem.** The second run did not recreate the API, because its settings were unchanged, so the
  queue stayed down until a restart. `db-role` now uses `--force-recreate`.
- **After the restart.** No permission errors; 12 jobs in the first two minutes (normal is about 7 a minute).
  Every object in both schemas belongs to `hiva_app`. The administrator's fingerprint is unchanged.

## ADR-160 — The metro katibeh inventory, one space per katibeh

**Context.** On 2026-12-22 the owner sent «کتیبه جدید اصلی همشهری.xlsx» and asked for the metro section to be
analysed and the database updated. The module had lines and stations but no trains. The file lists every
katibeh of lines 1, 2, 3, 4, 6 and 7 and of the airport branch:
- 169 trains, 1,167 wagons, 17,212 katibehs;
- each katibeh with a six-digit code (train number, wagon, position), an orientation, a size, a size code
  and its current state: empty, cultural content, or out of service.

**Decision.**
- **One space per katibeh.** Each katibeh is its own `KATIBEH` space with quantity 1. Its label begins with
  the code, so each keeps the identity the owner's team uses, and the import can find it again.
- **The importer.** It runs as `cli import:metro-katibeh` and `infrastructure/hivamis import-metro-katibeh`.
  - Its input is a file made beforehand from the spreadsheet (`metro-katibeh/1`), and every word a person
    reads is already in that file.
  - Without `--commit` it only reports what it would make.
  - A train is matched by line and code, a wagon by number, a katibeh by code.
  - Run again, it makes nothing twice. It updates what changed and deletes nothing. A katibeh the file no
    longer names is counted in the report.
- **What the file says, kept as it is.**
  - A katibeh marked out of service, and train DC207 («ممنوع — خارج از قرارداد»), are inactive.
  - "Cultural content" stays active and is written in the katibeh's note. It is not made into a booking,
    because the file gives no dates.
  - Train notes from the file are kept: پرگار, بدون فریم, فاقد لیبل فرهنگی.
  - The airport trains go under line 1, whose stations include the airport branch.
- **Fixes the file needed.**
  - «Ac330» and «Ac310» became AC330 and AC310.
  - The heading «502» became AC502. Its katibeh codes and sizes are those of the AC5xx trains.
- **Not imported.**
  - «مانده گیری»: its formulas are broken (#REF!), and the system counts what is free by itself.
  - «معشوری»: it names commercial brands (بانک ملت, دکتر هداوند and others) on 152 katibehs of DC211, DC214
    and DC215 where the line sheet says empty or cultural. Neither sheet has dates, so neither is made into a
    booking. Each of the 192 katibehs it mentions carries a note saying what «معشوری» shows.
- **Screens, for thousands of katibehs.**
  - The line page shows each train's and each katibeh's note, so cultural content, an out-of-service
    katibeh and the «معشوری» brand are seen without opening the katibeh.
  - Katibehs are listed by code.
  - The booking form narrows a line's katibehs by train and by a search on code or size. It shows at most
    400 rows at a time, and one button picks every free katibeh in the list.
  - The availability list and the reports read at most 5,000 and 20,000 spaces; now 30,000 and 60,000.
    Measured with the full inventory: a line page in 0.1 s, a line's availability in 0.3 s, all lines in
    0.7 s.

Test: `113-metro-katibeh`.

## ADR-161 — The «معشوری» sheet decides DC211, DC214 and DC215, and its brands become bookings

**Date:** 2026-12-22 · **Status:** accepted

**Context.** ADR-160 imported the katibeh inventory and left a conflict open. The «معشوری» sheet names a
commercial brand on 152 katibehs of trains DC211, DC214 and DC215. The line 2 sheet calls 150 of them free
and 2 cultural. The owner settled it: «برگهٔ معشوری درست است، طبق آن رزرو بساز».

**Decision.**
- **The sheet's word wins** for every katibeh it lists, unless the line sheet marks it out of service.
  - A brand there makes the katibeh free in the inventory, with the brand in its note, and booked by that brand.
  - «فرهنگی» makes it cultural; 0 makes it free.
  - `metro-katibeh-from-xlsx.py` reads it this way; importing again updated the notes of these katibehs.
- **One booking per brand.** `metro-bookings-from-xlsx.py` writes `metro-bookings/1`.
  `hivamis import-metro-bookings` runs the CLI `import:metro-bookings` (`src/onboarding/metro-bookings.ts`).
  - Each booking is made as the booking form makes it: under the metro lock, refused if a katibeh is taken or
    out of service on those days, with its own code, its own audit entry and the amount the monthly prices
    give.
  - A dry run first, a backup before writing. Run again, a booking with the same client, title and days is
    kept.
- **Dates.** The sheet has none. The owner chose 1 to 30 Dey 1405 (2026-12-22 to 2027-01-20), confirmed.
  Each booking's note says the dates are provisional and must be matched to the contract.
- **«فرهنگی-کیف لایت»** (2 katibehs) is booked to کیف لایت, and its booking says so.
- **Clients by name.** None of the eight brands is a customer in the CRM, so each booking carries the brand as
  its client name. Linking them to customers is left to the people who know the contracts.
- **Amounts are 0** until the katibehs have monthly prices.

**Not taken.** Column J of «معشوری» lists «غنچه» beside two katibehs (and «215 / 5 / غنچه» in its header). It
reads like a plan for the next client, not a current one, so it was not booked.

**Tests.** `114-metro-bookings`: a dry run, one booking per brand, a rerun, a taken or inactive katibeh, an
unknown code.


## ADR-162 — Confidential notes, mentions with seen-times, deadlines and «پیگیری‌ها»; the account desk's filters

**Date.** 2026-12-22. **Asked by.** The owner: «گزینه انتخاب محرمانگی نوشته ها و یادداشت ها و پیوست ها اجرا نشده،
در آن بخش باید امکان منشن کردن افراد هم اضافه بشود. بخش ددلاین و پیگیری … هم نیست … میز اکانت فیلتر پیشرفته نداره.
تو بخش گزارش گیری … هم تاریخ ثبت میخوام، هم منشن، هم بشه ددلاین اضافه کرد و اگه از ددلاین عبور کرد به طرفین نوتیف
اخطار داده بشه. هم تاریخ ثبت و تاریخی که فرد منشن شده دیده نمایش داده بشه.» The owner mentioned an earlier
description of deadlines; it was not found in the docs, so this paragraph is the specification.

**Decision.**
- A note (`comments`) may be **confidential**. It is read by its writer, the people on it (chosen readers and the
  mentioned), holders of the chosen roles in their own right (a delegated role does not open it, as for files,
  ADR-141) and the system administrator. Its files become confidential with the same readers. The rule is one
  function, `mayReadNoteSync` (src/notes/access.ts), used by the record's notes, the follow-ups list, «سوابق من» and
  the case report.
- **Mentions** are rows of `comment_people` (`mentioned`, `reader`, `seenAt`). A mentioned person is notified
  (`NOTE_MENTION`, also by messenger and push). The first time they open the record's notes or «پیگیری‌ها», `seenAt`
  is kept, and it is never overwritten. The writer and the administrator see who was mentioned and when each saw it.
- A note may have a **deadline**. The writer (or the administrator) sets, moves or removes it. The writer, anyone
  mentioned or the administrator marks it done, or opens it again, and the others are told (`NOTE_DONE`). The job
  `notes:remind` runs every five minutes. It warns the writer and everyone mentioned once per deadline
  (`NOTE_OVERDUE`, WARNING), claiming the note in `overdueNoticeAt` before sending. Moving the deadline clears the claim.
- A confidential note's notice never carries its words.
- **«پیگیری‌ها»** (/follow-ups, under «کار من») lists the notes with a deadline or a mention: mine, written by me,
  mentioning me, or for the administrator the whole organisation. It filters by status (open, overdue, unseen,
  done, any), colleague, text, and a range of registered or deadline dates. Its Excel export is audited (EXPORT).
- **Case report:** the notes section shows the registered time, the mentioned with their seen-times, the deadline
  and the state. Confidential notes are left out for a reader who may not read them.
- **Account desk:** the briefs list's advanced filters (ADR-146, by the server). Beside them, a search on title,
  code or client, plus the desk section, the unit needed, the stage and an order.

**Tests.** `115-note-follow-ups` covers mention, seen-time, confidential reading and its file, the notice without
words, the deadline warning once and again after a move, done-marking rights, and the list's filters and export.

## ADR-163 — The account team adds a new marketer where it registers a client

**Date.** 2026-12-26. **Asked by.** The owner: «گزینه بازیاب تازه در صفحه ثبت مشتری تازه برای کارشناسان اکانت و
کارشناسان امور مشتریان نمایش داده نشده، آنها باید بتوانند بازاریاب جدید اضافه کنند». On the server both job titles
(«کارشناس اکانت», «کارشناس امور مشتریان») hold the role `ACCOUNT_EXEC`.

**Decision.**
- A new permission, `crm.marketer.add`, lets its holder add a marketer (`POST /lead-referrers` with kind MARKETER)
  and shows «+ بازاریاب تازه» in the lead source picker and the form engine's marketer field. `admin.settings`
  still allows it as before. Editing or retiring a marketer stays `admin.settings` only, since marketers may be owed
  a commission and the administrator keeps that list. Permissions are now 146.
- `ACCOUNT_EXEC` holds it by default; the full-access roles hold it as everything. The administrator can take it
  from the role, or give it to another role, in the role editor; no role is named in the check.
- It is split from `record.edit_all` (`SPLIT_PERMISSIONS`), so an account role grant saved before this change
  gains it, and a grant saved after says exactly what the administrator chose.

**Tests.** `027-lead-sources`: the account executive sees the option, adds a marketer (audited), cannot retire it;
the sales representative is still refused.

## ADR-164 — The system administrator controls the full-access roles too

**Date.** 2026-12-26. **Asked by.** The owner: «مدیر سیستم باید بتواند دسترسی کسانی که دسترسی کامل دارند را هم کنترل کند».
This revises Hivamis task 6, where the four full-access roles were fixed.

**Decision.**
- `CEO`, `DEPUTY` and `ACCOUNT_MANAGER` still start with every permission but oversight. The system administrator,
  in their own right (`isSystemAdmin`, never by delegation), may grant one of them a list in the role editor, like
  any other role. Another holder of `admin.roles` gets `403 SYSTEM_ADMIN_ONLY`.
- «بازگرداندن دسترسی کامل» saves the grant `['*']` (`FULL_ACCESS_GRANT`). It means everything, including permissions
  added to the code later; a narrowed list does not gain later permissions, as for any role.
- `SUPER_ADMIN` (`FIXED_ROLES`) is never granted (`400 FIXED_ROLE`, and the database check `role_grants_not_fixed_role`
  in place of `role_grants_not_full_access`). It controls the others, and narrowing it could leave nobody able to undo it.
- Per-person denials already applied to holders of these roles (the system administrator excepted); unchanged.
- Each grant is a new version of the rules and stamps holders' tokens stale, so a narrowing applies on the next
  request; the grant history shows «دسترسی کامل» for a `'*'` row.

**Tests.** `028-role-grants`: the system administrator narrows the deputy and restores it; the managing director is
refused; `SUPER_ADMIN` is refused by the route and the database. `064-team-chat`: oversight stays nobody's by default.
