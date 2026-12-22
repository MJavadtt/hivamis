-- ADR-162: confidential notes, mentions with the time each was seen, and a note's deadline.
ALTER TABLE "comments" ADD COLUMN "confidential" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "readerRoleCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "deadlineAt" TIMESTAMP(3),
  ADD COLUMN "doneAt" TIMESTAMP(3),
  ADD COLUMN "doneById" TEXT,
  ADD COLUMN "overdueNoticeAt" TIMESTAMP(3);
CREATE INDEX "comments_deadlineAt_idx" ON "comments"("deadlineAt");

CREATE TABLE "comment_people" (
  "id" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "mentioned" BOOLEAN NOT NULL DEFAULT false,
  "reader" BOOLEAN NOT NULL DEFAULT false,
  "seenAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "comment_people_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "comment_people_commentId_userId_key" ON "comment_people"("commentId", "userId");
CREATE INDEX "comment_people_userId_idx" ON "comment_people"("userId");
ALTER TABLE "comment_people" ADD CONSTRAINT "comment_people_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "comment_people" ADD CONSTRAINT "comment_people_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
