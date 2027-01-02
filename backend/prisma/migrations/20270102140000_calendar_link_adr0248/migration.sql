-- ADR-0248: one private calendar link per person per trip.
ALTER TABLE "Membership" ADD COLUMN "calendarCode" TEXT;
CREATE UNIQUE INDEX "Membership_calendarCode_key" ON "Membership"("calendarCode");
