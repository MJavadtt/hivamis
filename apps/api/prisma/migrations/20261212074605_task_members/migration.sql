-- ADR-138: co-assignees of a task. Additive only: no existing row or column changes.
CREATE TABLE "task_members" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_members_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "task_members_userId_idx" ON "task_members"("userId");
CREATE UNIQUE INDEX "task_members_taskId_userId_key" ON "task_members"("taskId", "userId");

ALTER TABLE "task_members" ADD CONSTRAINT "task_members_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_members" ADD CONSTRAINT "task_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_members" ADD CONSTRAINT "task_members_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The two new task states (ADR-138). Widened only: every state allowed before is still allowed.
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_state_check";
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_state_check" CHECK ("state" IN ('CREATED', 'ASSIGNED', 'REASSIGNED', 'ACCEPTED', 'CLARIFICATION_REQUESTED', 'IN_PROGRESS', 'BLOCKED', 'SUBMITTED', 'IN_QC', 'REVISION_REQUIRED', 'APPROVED', 'CLOSED', 'CANCELLED'));
