-- ADR-153: a task's accountability record, its notice rules, and the notices sent.
-- CreateTable
CREATE TABLE "task_events" (
    "id" TEXT NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "organizationId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'USER',
    "actorId" TEXT,
    "assigneeId" TEXT,
    "previousAssigneeId" TEXT,
    "fromState" TEXT,
    "toState" TEXT,
    "note" TEXT,
    "details" JSONB NOT NULL DEFAULT '{}',
    "refKey" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_notice_rules" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "afterHours" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "repeatHours" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "maxTimes" INTEGER NOT NULL DEFAULT 1,
    "escalateAfterHours" DECIMAL(7,2),
    "escalateTo" TEXT NOT NULL DEFAULT 'ACCOUNT_OWNER',
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_notice_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_notices_sent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "cycle" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_notices_sent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "task_events_seq_key" ON "task_events"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "task_events_refKey_key" ON "task_events"("refKey");

-- CreateIndex
CREATE INDEX "task_events_taskId_seq_idx" ON "task_events"("taskId", "seq");

-- CreateIndex
CREATE INDEX "task_events_organizationId_at_idx" ON "task_events"("organizationId", "at");

-- CreateIndex
CREATE INDEX "task_events_organizationId_actorId_at_idx" ON "task_events"("organizationId", "actorId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "task_notice_rules_organizationId_code_key" ON "task_notice_rules"("organizationId", "code");

-- CreateIndex
CREATE INDEX "task_notices_sent_organizationId_sentAt_idx" ON "task_notices_sent"("organizationId", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "task_notices_sent_taskId_code_cycle_step_userId_key" ON "task_notices_sent"("taskId", "code", "cycle", "step", "userId");

-- AddForeignKey
ALTER TABLE "task_notices_sent" ADD CONSTRAINT "task_notices_sent_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The record is append-only: nothing changes a row or takes one away, whoever asks.
CREATE FUNCTION task_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'task events are append-only' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "task_events_append_only" BEFORE UPDATE OR DELETE ON "task_events" FOR EACH ROW EXECUTE FUNCTION task_events_append_only();
CREATE TRIGGER "task_events_no_truncate" BEFORE TRUNCATE ON "task_events" FOR EACH STATEMENT EXECUTE FUNCTION task_events_append_only();

-- What a move is called in the record.
CREATE FUNCTION task_event_kind(action text, from_state text, to_state text, opening boolean) RETURNS text AS $$
  SELECT CASE
    WHEN opening THEN 'OPENED'
    WHEN action = 'step_back' THEN 'STEPPED_BACK'
    WHEN action = 'decline' THEN 'DECLINED'
    WHEN action = 'clarify' THEN 'CLARIFIED'
    WHEN to_state = 'ASSIGNED' THEN 'ASSIGNED'
    WHEN to_state = 'REASSIGNED' THEN 'REASSIGNED'
    WHEN to_state = 'ACCEPTED' THEN 'ACCEPTED'
    WHEN to_state = 'CLARIFICATION_REQUESTED' THEN 'CLARIFICATION_REQUESTED'
    WHEN to_state = 'IN_PROGRESS' AND from_state IN ('BLOCKED', 'REVISION_REQUIRED') THEN 'RESUMED'
    WHEN to_state = 'IN_PROGRESS' THEN 'STARTED'
    WHEN to_state = 'BLOCKED' THEN 'BLOCKED'
    WHEN to_state = 'SUBMITTED' THEN 'SUBMITTED'
    WHEN to_state = 'IN_QC' THEN 'REVIEW_STARTED'
    WHEN to_state = 'REVISION_REQUIRED' THEN 'RETURNED'
    WHEN to_state = 'APPROVED' THEN 'APPROVED'
    WHEN to_state = 'CLOSED' THEN 'COMPLETED'
    WHEN to_state = 'CANCELLED' THEN 'CANCELLED'
    ELSE 'MOVED' END
$$ LANGUAGE sql IMMUTABLE;

-- A task is made; from a meeting's minutes it is made already handed to someone.
CREATE FUNCTION task_events_from_task() RETURNS trigger AS $$
BEGIN
  INSERT INTO "task_events" ("id", "organizationId", "taskId", "kind", "actorId", "assigneeId", "toState", "refKey", "at")
  VALUES (gen_random_uuid()::text, NEW."organizationId", NEW."id", 'CREATED', NEW."createdById", NEW."assigneeId", NEW."state", 'created:' || NEW."id", NEW."createdAt")
  ON CONFLICT ("refKey") DO NOTHING;
  IF NEW."state" = 'ASSIGNED' AND NEW."assigneeId" IS NOT NULL THEN
    INSERT INTO "task_events" ("id", "organizationId", "taskId", "kind", "actorId", "assigneeId", "toState", "refKey", "at")
    VALUES (gen_random_uuid()::text, NEW."organizationId", NEW."id", 'ASSIGNED', NEW."createdById", NEW."assigneeId", NEW."state", 'assigned-at-birth:' || NEW."id", NEW."createdAt")
    ON CONFLICT ("refKey") DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "tasks_accountability" AFTER INSERT ON "tasks" FOR EACH ROW EXECUTE FUNCTION task_events_from_task();

-- Every move, from the workflow's own log; the task already carries who it is with now.
CREATE FUNCTION task_events_from_transition() RETURNS trigger AS $$
DECLARE
  holder text;
  before_holder text;
BEGIN
  SELECT "assigneeId" INTO holder FROM "tasks" WHERE "id" = NEW."entityId";
  SELECT "assigneeId" INTO before_holder FROM "task_events" WHERE "taskId" = NEW."entityId" ORDER BY "seq" DESC LIMIT 1;
  INSERT INTO "task_events" ("id", "organizationId", "taskId", "kind", "source", "actorId", "assigneeId", "previousAssigneeId", "fromState", "toState", "note", "details", "refKey", "at")
  VALUES (gen_random_uuid()::text, NEW."organizationId", NEW."entityId",
    task_event_kind(NEW."action", NEW."fromState", NEW."toState", NEW."opening"),
    CASE WHEN NEW."cascade" THEN 'SYSTEM' ELSE 'USER' END, NEW."actorId", holder,
    CASE WHEN before_holder IS DISTINCT FROM holder THEN before_holder END,
    NEW."fromState", NEW."toState", NEW."reason",
    jsonb_strip_nulls(jsonb_build_object('action', NEW."action", 'onBehalfOfId', NEW."onBehalfOfId")),
    'move:' || NEW."id", NEW."createdAt")
  ON CONFLICT ("refKey") DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "state_transitions_accountability" AFTER INSERT ON "state_transitions" FOR EACH ROW WHEN (NEW."entityType" = 'task') EXECUTE FUNCTION task_events_from_transition();

-- An edit that moves the deadline, or puts another person's name on work already handed out.
CREATE FUNCTION task_events_from_audit() RETURNS trigger AS $$
BEGIN
  IF jsonb_typeof(NEW."before") <> 'object' OR jsonb_typeof(NEW."after") <> 'object' THEN RETURN NEW; END IF;
  IF NEW."before" ? 'dueDate' AND NEW."after" ? 'dueDate' AND NEW."before"->>'dueDate' IS DISTINCT FROM NEW."after"->>'dueDate' THEN
    INSERT INTO "task_events" ("id", "organizationId", "taskId", "kind", "actorId", "assigneeId", "details", "refKey", "at")
    VALUES (gen_random_uuid()::text, NEW."organizationId", NEW."entityId", 'DEADLINE_CHANGED', NEW."actorId", NEW."after"->>'assigneeId',
      jsonb_build_object('from', NEW."before"->'dueDate', 'to', NEW."after"->'dueDate'), 'deadline:' || NEW."id", NEW."createdAt")
    ON CONFLICT ("refKey") DO NOTHING;
  END IF;
  IF NEW."before" ? 'assigneeId' AND NEW."after" ? 'assigneeId' AND NEW."before"->>'assigneeId' IS DISTINCT FROM NEW."after"->>'assigneeId'
     AND COALESCE(NEW."after"->>'state', 'CREATED') <> 'CREATED' THEN
    INSERT INTO "task_events" ("id", "organizationId", "taskId", "kind", "actorId", "assigneeId", "previousAssigneeId", "toState", "details", "refKey", "at")
    VALUES (gen_random_uuid()::text, NEW."organizationId", NEW."entityId", 'REASSIGNED', NEW."actorId", NEW."after"->>'assigneeId', NEW."before"->>'assigneeId',
      NEW."after"->>'state', '{"action": "edit"}'::jsonb, 'holder:' || NEW."id", NEW."createdAt")
    ON CONFLICT ("refKey") DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "audit_events_accountability" AFTER INSERT ON "audit_events" FOR EACH ROW WHEN (NEW."entityType" = 'task' AND NEW."action" = 'UPDATE' AND NEW."before" IS NOT NULL AND NEW."after" IS NOT NULL) EXECUTE FUNCTION task_events_from_audit();

-- A note: that it was written, by whom and when — its words stay in the note.
CREATE FUNCTION task_events_from_comment() RETURNS trigger AS $$
DECLARE
  task record;
BEGIN
  SELECT "id", "organizationId", "assigneeId" INTO task FROM "tasks"
    WHERE "id" = COALESCE(NEW."taskId", CASE WHEN NEW."entityType" = 'task' THEN NEW."entityId" END);
  IF NOT FOUND THEN RETURN NEW; END IF;
  INSERT INTO "task_events" ("id", "organizationId", "taskId", "kind", "actorId", "assigneeId", "details", "refKey", "at")
  VALUES (gen_random_uuid()::text, task."organizationId", task."id", 'COMMENTED', NEW."authorId", task."assigneeId", jsonb_build_object('commentId', NEW."id"), 'comment:' || NEW."id", NEW."createdAt")
  ON CONFLICT ("refKey") DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "comments_accountability" AFTER INSERT ON "comments" FOR EACH ROW EXECUTE FUNCTION task_events_from_comment();

-- What was already recorded about the tasks that are here: the same facts, from the same tables, with
-- their own times. Nothing is guessed: a first view was never recorded before today, so none is written.
INSERT INTO "task_events" ("id", "organizationId", "taskId", "kind", "source", "actorId", "assigneeId", "previousAssigneeId", "fromState", "toState", "note", "details", "refKey", "at")
SELECT gen_random_uuid()::text, e.org, e.task, e.kind, e.source, e.actor, e.holder, e.before_holder, e.from_state, e.to_state, e.note, e.details || '{"backfilled": true}'::jsonb, e.ref, e.at
FROM (
  SELECT t."organizationId" org, t."id" task, 'CREATED' kind, 'USER' source, t."createdById" actor, NULL::text holder, NULL::text before_holder,
    NULL::text from_state, 'CREATED' to_state, NULL::text note, '{}'::jsonb details, 'created:' || t."id" ref, t."createdAt" at, 0 rank
  FROM "tasks" t
  UNION ALL
  SELECT t."organizationId", t."id", 'ASSIGNED', 'USER', t."createdById", t."assigneeId", NULL, NULL, 'ASSIGNED', NULL, '{}'::jsonb, 'assigned-at-birth:' || t."id", t."createdAt", 1
  FROM "tasks" t
  WHERE t."assigneeId" IS NOT NULL AND t."state" <> 'CREATED'
    AND NOT EXISTS (SELECT 1 FROM "state_transitions" s WHERE s."entityType" = 'task' AND s."entityId" = t."id" AND (s."toState" IN ('ASSIGNED', 'REASSIGNED') OR s."opening"))
  UNION ALL
  SELECT s."organizationId", t."id", task_event_kind(s."action", s."fromState", s."toState", s."opening"), CASE WHEN s."cascade" THEN 'SYSTEM' ELSE 'USER' END, s."actorId",
    CASE WHEN NOT EXISTS (SELECT 1 FROM "state_transitions" r WHERE r."entityType" = 'task' AND r."entityId" = t."id" AND r."toState" = 'REASSIGNED') THEN t."assigneeId" END,
    NULL, s."fromState", s."toState", s."reason", jsonb_build_object('action', s."action"), 'move:' || s."id", s."createdAt", 2
  FROM "state_transitions" s JOIN "tasks" t ON s."entityType" = 'task' AND s."entityId" = t."id"
  UNION ALL
  SELECT a."organizationId", t."id", 'DEADLINE_CHANGED', 'USER', a."actorId", NULL, NULL, NULL, NULL, NULL,
    jsonb_build_object('from', a."before"->'dueDate', 'to', a."after"->'dueDate'), 'deadline:' || a."id", a."createdAt", 3
  FROM "audit_events" a JOIN "tasks" t ON a."entityType" = 'task' AND a."entityId" = t."id"
  WHERE a."action" = 'UPDATE' AND jsonb_typeof(a."before") = 'object' AND jsonb_typeof(a."after") = 'object'
    AND a."before" ? 'dueDate' AND a."after" ? 'dueDate' AND a."before"->>'dueDate' IS DISTINCT FROM a."after"->>'dueDate'
  UNION ALL
  SELECT t."organizationId", t."id", 'COMMENTED', 'USER', c."authorId", NULL, NULL, NULL, NULL, NULL, jsonb_build_object('commentId', c."id"), 'comment:' || c."id", c."createdAt", 4
  FROM "comments" c JOIN "tasks" t ON t."id" = COALESCE(c."taskId", CASE WHEN c."entityType" = 'task' THEN c."entityId" END)
) e
ORDER BY e.at, e.rank
ON CONFLICT ("refKey") DO NOTHING;
