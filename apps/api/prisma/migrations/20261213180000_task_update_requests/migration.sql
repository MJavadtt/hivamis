-- CreateTable
CREATE TABLE "task_update_requests" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "assigneeId" TEXT,
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "answer" TEXT,

    CONSTRAINT "task_update_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "task_update_requests_organizationId_taskId_answeredAt_idx" ON "task_update_requests"("organizationId", "taskId", "answeredAt");

-- AddForeignKey
ALTER TABLE "task_update_requests" ADD CONSTRAINT "task_update_requests_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_update_requests" ADD CONSTRAINT "task_update_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_update_requests" ADD CONSTRAINT "task_update_requests_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

