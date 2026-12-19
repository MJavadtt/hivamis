# Security audit, adversarial testing and hardening — 2026-12-19

Scope: the Hivamis code in this repository (API, web app, contracts, installer, Compose stack); the new server
192.168.11.2, checked **read-only**; and a local test copy of the API, attacked with HawkScan and by hand.

Every statement below rests on a command that was run, a test that passes, or a file in this repository. Where
something could not be done (production changes needing the owner's sudo, external DDoS protection, an
off-site copy), it is said so. No score is given and no certification is claimed.

Severity: **CRITICAL · HIGH · MEDIUM · LOW · INFORMATIONAL**. "Fixed" means changed, tested and committed.
"Owner" means it needs the owner's sudo, or a decision of theirs, on the server.

Commits: `248bc4b` (dependencies, nginx edge, containers), `585b02b` (two-step sign-in, shield, DAST setup),
`fc0ab36` (sealed backups, backup-verify, hardening runbook), `6a12f0a` (the API's own database role), and this
report's commit.

**Deployed** on 192.168.11.2 on 2026-12-19 (10:29–10:38 UTC), with `infrastructure/hivamis upgrade`:
- backup `hiva-db-20261219-102914.dump` taken first;
- both new migrations applied, the four services healthy, `/health` answering 200;
- the system administrator's password fingerprint unchanged (`11f8420c7530`);
- the API sees each visitor's real address (`TRUST_PROXY=1`), so the shield judges visitors one by one;
- nginx no longer names its version; the containers run with `no-new-privileges` and process limits.

`db-role` (ADR-159) was then run on the server at the owner's yes (backups `hiva-db-20261219-104809.dump`
and `…-105312.dump` taken first). The API now connects as `hiva_app`: not a superuser, owner of every object.
The first run missed the job queue's own schema, which stopped background jobs for about ten minutes
(10:48–10:58 UTC). This was found, fixed and verified the same hour; see ADR-159.

---

## 1. Attack surface

| Entry point | Exposure | Protection |
|---|---|---|
| Web (nginx, port 8080) | the office network; HTTPS on 80/443 once the owner's domain is set (ADR-129) | CSP and security headers (`infrastructure/docker/security-headers.conf`); per-address request and connection limits; sign-in routes limited separately (ADR-155) |
| API (Fastify, inside Docker only) | through nginx at `/api/` | helmet headers; 2 MB body limit; zod validation on every input; per-person rate limit; the shield (ADR-156) |
| SSH (22) | the office network | key login works; **password login is also on** (Owner, §7) |
| Postgres, the model server | not published outside Docker | Docker network only |

- **Routes.** The API registers 567 paths (708 operations), generated from its own route table by
  `apps/api/scripts/openapi-routes.ts`.
- **Routes reachable without sign-in.** A static pass found 58 routes with no sign-in check written next to
  them. Each was then sent a request with no sign-in:
  - **Public by design:** sign-in, sign-up and activation; Google/Telegram callbacks; the client approval link;
    e-signature sandbox links; the messenger webhook (secret in the path); `/auth/mfa/verify` (challenge token).
  - **23 others refused:** 21 answered 401. The avatar and guide-video streams answered 403, because they are
    signed links and the signature was wrong. None was open.
- **Third parties called.** Google sign-in, SMS, Web Push, the messenger, the tax system, e-signature. Each has
  an off switch, and the local test stack ran with all of them off.

## 2. Vulnerability assessment (summary)

| # | Finding | Severity | State |
|---|---|---|---|
| V1 | 28 dependency advisories (5 high) | HIGH | Fixed, except two accepted (§11) |
| V2 | No second factor for any account, including administrators | HIGH | Fixed: two-step sign-in available (ADR-157); enforcing it is the owner's decision (§17) |
| V3 | No automatic response to hostile traffic (alerts only, every 15 min) | MEDIUM | Fixed: the shield (ADR-156) |
| V4 | No request-rate, connection or body limits at the edge | MEDIUM | Fixed: nginx limits (ADR-155) |
| V5 | Backups unencrypted, on the same disk, never test-restored, not scheduled | HIGH | Fixed in code (ADR-158); schedule and off-site copy are the owner's (§15) |
| V6 | Server firewall inactive; SSH accepts passwords (and the password is simple); no fail2ban | HIGH | Owner: steps with undo in `docs/operations.md` |
| V7 | Containers without `no-new-privileges` or process limits | LOW | Fixed (ADR-155) |
| V8 | An advisory-lock query built by string interpolation (value from the server, not the user) | INFORMATIONAL | Fixed: parameterised |
| V9 | DAST: email addresses in staff-directory responses | LOW | By design; triaged as false positive with the reason (§5) |
| V10 | The HawkScan API key was pasted into a chat | MEDIUM | Owner: revoke and replace it in StackHawk |
| V11 | The old server still runs the older code and dependencies | MEDIUM | Owner: stop it after the switch-over (it is kept running by the owner's decision) |
| V12 | The API connects to Postgres as the image's bootstrap role, which is a superuser: an injection, were one found, would have the database server's full power | MEDIUM | Fixed and deployed (ADR-159): the API runs as `hiva_app` on the server |

No CRITICAL finding: no way was found to read or change data without signing in, or across organisations.

## 3. Critical findings

None at CRITICAL. The HIGH ones are V1, V2, V5 and V6. V1, V2 and V5 are fixed in code. V6 and the remaining
parts of V5 wait on the owner's sudo on the server.

## 4. Authentication and authorization

**Already present and confirmed:**
- Argon2 password hashes.
- Wrong passwords slow the (account, /24 network) pair, not the account, and a flood raises an alert
  (`tests/046-sign-in-throttle`).
- Short-lived access tokens; the refresh token lives in an httpOnly cookie; refresh rotation with reuse detection
  (`REFRESH_TOKEN_REUSE`).
- A signed-out, deactivated or demoted person's token stops at once (audit SEC-3).
- Every route declares its permission, and every query is scoped to the caller's organisation. The tenant sweep
  and read sweep (`tests/039`, `tests/057`, `tests/069`) fail on any unreviewed query.

**Added:**
- **Two-step sign-in (ADR-157).**
  - RFC 6238 codes, checked against the RFC's own test vector; the secret sealed with AES-256-GCM.
  - A code works once, even under concurrent use; recovery codes are hashed and spent on use.
  - It is enforced in the one function every way in passes through, so Google and Telegram cannot go round it.
  - Tests: API `112-mfa` (9), web `mfa` (3).
- **Signed-in attack signatures** (ADR-156) raise a `SUSPICIOUS_INPUT` alert: a hint that the account may be in
  someone else's hands.

## 5. API security (DAST)

HawkScan v6.7.4 (official binary, SHA-256 checked against the manifest) was run against the **local test API
only**:
- port 4300, with a copy of the test database and every outside service off;
- signed in as a seed account with ordinary rights;
- driven by the generated route list.

**Scan 2** (before this work):
- signed in correctly; 675 URLs; passive and active scans complete;
- **High 0, Medium 0, Low 3**: "Information Leak — Email Address" on `/auth/me`, `/people` and `/users`.
- These are by design. Signed-in colleagues of the same organisation see each other's work email in the staff
  directory. Standing fields (phone, status, roles) need `admin.users`, and `/auth/me` returns the caller's own
  address. The three were triaged as false positives on the platform, with that reason.

**Scan 3** (after this work, commit 6a12f0a):
- signed in correctly; 675 URLs, including all nine new routes (two-step sign-in, blocks, reset);
- **High 0, Medium 0, Low 0 new.** The same three email findings remain, already triaged.

## 6. Database

- **Access.** Postgres is reachable only inside Docker. **The application connects as the image's bootstrap
  role, a superuser (V12).** Every query goes through Prisma's parameterised calls, and the raw SQL was
  reviewed (below), so no injection path is known. A non-superuser role is still the right floor: `infrastructure/hivamis db-role` (ADR-159) moves the API to one
  (tested on a copy: migrations, sign-in, reads and writes all work; `COPY … TO PROGRAM` refused).
- **Tables and migrations.** 178 tables. Migrations are additive; the two new ones only create tables
  (`ip_blocks`, `user_mfa`).
- **Raw SQL.** Every use of raw SQL was reviewed: fixed strings or server-side values only, and the one
  interpolated value is now a parameter.
- **Audit trail.** Audit rows are never deleted (owner's rule).
- **Integrity.** Backups now carry a SHA-256 list, and `backup-verify` compares a restored copy with the live
  database (§15).

## 7. Linux server (read-only check of 192.168.11.2)

**In order:**
- Ubuntu 24.04.4, kernel 6.8.0-155; unattended-upgrades on, with 0 security updates pending.
- `.env` is mode 600. The API container runs as an unprivileged user. Docker log rotation is set.

**Needs the owner (exact steps with checks and undo in `docs/operations.md` → *Server hardening*):**
- **ufw inactive.** Allow 22 and 8080 from 192.168.11.0/24 only.
- **SSH accepts passwords**, and the account password is simple. Key login works, so password login can go.
- **No fail2ban.**

Nothing was changed on the server in this mission. Changing its firewall or SSH needs sudo, which is the owner's
to type, and a way back that is checked first.

## 8. Network and infrastructure

- **Published ports.** Only 22 and 8080 listen on all interfaces. Docker-published ports bypass ufw, so the
  runbook shows how to bind 8080 to the office address.
- **Internet exposure.** None yet: remote HTTPS waits on the owner's domain and router (ADR-129). When it comes,
  80/443 get the same nginx limits.
- **Containers.** `no-new-privileges` and process limits on all services. Checked with `docker compose config`
  and `nginx -t` on the server, in a throwaway directory that was removed afterwards.

## 9. DDoS resilience

**What exists now:**
- per-address limits at nginx: 60 req/s on the API (burst 300), 2 req/s on sign-in (burst 20), 200 connections;
- short client timeouts;
- body limits (1 MB on sign-in, 2 MB on the API);
- the per-person rate limit in the API;
- the shield, which blocks addresses sending hostile anonymous traffic.

**What cannot be done here:** a single machine on an office line cannot absorb a volumetric attack. Protection
against that sits upstream, with the ISP or a scrubbing/CDN service in front of the public address. It becomes
relevant only once the system is published to the internet. It is listed in §17, not claimed.

## 10. Source code (SAST)

- No `eval` or dynamic `Function`, no shell execution from request data, no `dangerouslySetInnerHTML`.
- Profile photos are re-encoded on the server; other uploads are stored under the type they declare and served
  as downloads.
- Secrets stay out of the repository: `.env` files are ignored, and `stackhawk.yml` names only environment
  variables.
- Every new query was added to the reviewed tenant and read sweeps, so the sweeps still fail on an unreviewed one.

## 11. Dependencies and CVEs

`pnpm audit --prod`: 28 advisories (5 high, 18 moderate, 5 low) went down to 2:
- **zod 3.25.76** (high, memory exhaustion on oversized collections). There is no patched 3.x; moving to zod 4
  touches every contract and is its own project. Bounded by the 2 MB body limit. **Accepted, with this reason.**
- **glob 7** inside exceljs → archiver-utils. The vulnerable function is not called. **Accepted.**

## 12. Hardening change log

| Change | Where | Rollback |
|---|---|---|
| Patched dependencies, overrides | `package.json`, `apps/*/package.json`, lockfile | `git revert 248bc4b` + upgrade |
| nginx edge limits, `server_tokens off`, timeouts | `infrastructure/docker/nginx.conf` | same commit |
| `no-new-privileges`, `pids_limit` | `docker-compose.yml` | same commit |
| The shield | `apps/api/src/security/shield.ts`, `ip_blocks` | `SHIELD_MODE=off` (no code change) |
| Two-step sign-in | `auth/totp.ts`, `auth/mfa.ts`, `routes/mfa.ts`, `user_mfa` | each person turns it off; an administrator resets it |
| Sealed backups, `backup-verify` | `infrastructure/hivamis` | leave `BACKUP_KEY_FILE` empty |
| Parameterised advisory lock | `apps/api/src/routes/metro.ts` | revert the line |
| The API's own database role | `infrastructure/hivamis db-role`, `docker-compose.yml` | empty `POSTGRES_APP_USER`, `docker compose up -d api` |

## 13. Automated threat detection

```
request ──► nginx limits (429) ──► shield: signatures + 401/403/404 score per anonymous address
                                       │ threshold → temporary block (15 min, doubling to 24 h)
                                       │ signed-in + signature → SUSPICIOUS_INPUT alert
                                       ▼
            SecurityAlert + audit row + notice to admin.audit holders ──► security page: review, lift with reason
every 15 min: anomaly scan (sign-in floods, token reuse, unusual exports, …) ──► SecurityAlert
```

Response levels:
- **LOW:** recorded.
- **MEDIUM:** an alert (suspicious input, anomalies).
- **HIGH:** an automatic temporary block plus an alert.
- **CRITICAL:** a person decides (§14).

There is no automatic account lock-out, so an attacker cannot lock a colleague out, and no hack-back.

## 14. Incident response playbook

1. **See.** The security page lists alerts and blocks; administrators get a notice for each block.
2. **Contain.**
   - Blocks are already automatic.
   - Deactivate an account in the user editor (its sessions end at once).
   - Reset its two-step sign-in, with a reason.
   - Set `SHIELD_MODE=enforce` if it was on monitor.
3. **Evidence.**
   - The audit trail: who, what, when, from which address, request id. It is never deleted.
   - `ip_blocks` holds each block's evidence.
4. **Eradicate.** Rotate what may be exposed:
   - `JWT_SECRET` ends every session. If `MFA_KEY` is unset, changing it also turns two-step sign-in off for
     everyone.
   - Passwords, through the user editor.
   - Outside keys.
5. **Recover.** `infrastructure/hivamis restore --db … --storage … --yes` from a backup that `backup-verify`
   checked.
6. **Learn.** Add a test that would have caught it, the way every audit item here has one.

## 15. Backup and disaster recovery

- **Code (ADR-158).**
  - Backups are sealed with AES-256 and carry a SHA-256 list.
  - `backup-verify` restores into a scratch database beside the live one, compares, and drops it.
  - Restore accepts sealed files and refuses a wrong key before stopping anything.
- **Tested for real** against a local copy, with a stand-in for `docker`:
  - 177 tables, 19 people and 1,539 audit rows matched; the restore took 1 s;
  - a changed byte, and a wrong passphrase, were both refused;
  - a sealed restore brought the data back;
  - nothing decrypted and no scratch database was left behind.
- **RPO / RTO.** With the nightly schedule in `docs/operations.md`, RPO is 24 h. RTO is the restore time
  `backup-verify` reports on the server, plus start-up. It has not yet been measured on the server.
- **Owner:** create the passphrase file and keep a copy elsewhere; install the two crontab lines; copy
  `backups/` off the machine regularly.

## 16. Security regression tests

| Suite | Result |
|---|---|
| API (vitest, real Postgres per file) | 1065 / 1065 passed, 112 files |
| Web (vitest) | 526 / 526 passed |
| Typecheck, all packages | clean |
| New: `111-shield` (8), `112-mfa` (9), web `mfa` (3), installer backup test in `036` | passed |
| HawkScan scan 2 | High 0 · Medium 0 · Low 3 (by design, triaged) |
| HawkScan scan 3 (after the changes) | High 0 · Medium 0 · no new Low; the 9 new routes reached |

## 17. Remaining risks and limitations

| Risk | Severity | What is needed |
|---|---|---|
| Server firewall off, SSH passwords, no fail2ban | HIGH | owner's sudo; steps and undo in operations.md |
| No scheduled, off-machine backup yet | HIGH | owner: passphrase file, crontab, an off-machine copy |
| Two-step sign-in not enforced for administrators | MEDIUM | the owner turns it on for their own account first, then decides whether to require it |
| The old server runs older code and dependencies | MEDIUM | stop it after the switch-over |
| The HawkScan key was exposed in a chat | MEDIUM | revoke it in StackHawk and issue a new one |
| zod 3 advisory | LOW (bounded) | move to zod 4 as its own project |
| No volumetric DDoS protection | LOW now (not on the internet); HIGH once published | ISP or scrubbing service in front of the public address |
| Chromium for PDFs runs with `--no-sandbox` inside the unprivileged container | LOW | it renders only the system's own pages; a separate sandboxed renderer is possible later |
| The shield remembers scores per API process | INFORMATIONAL | correct for the single API instance; with several, share the state |

## 18. Acceptance

**Done and verified in this mission:**
- dependencies patched;
- edge limits and container limits;
- an automatic, audited and reversible response to hostile traffic;
- two-step sign-in that no way in can avoid;
- sealed backups that are proved by restoring them;
- every new query reviewed;
- the full test suites passing;
- a DAST scan with no High or Medium finding.

**Not done here, because it needs the owner's access or decision:**
- the server's firewall, SSH and fail2ban;
- the backup schedule and off-site copy;
- requiring two-step sign-in for administrators;
- stopping the old server;
- revoking the exposed scanner key;
- upstream DDoS protection before publishing to the internet.

**Overall maturity.** The application layer has layered controls with tests behind each: authentication,
per-organisation authorization, audit, detection, response and recovery. The operating-system layer of the new
server is where the remaining HIGH risks are, and each has a written, reversible step. This is an assessment
from evidence, not a score or a certificate.
