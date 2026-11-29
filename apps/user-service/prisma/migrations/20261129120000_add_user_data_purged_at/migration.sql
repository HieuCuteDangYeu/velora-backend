-- Set once every service has erased a deleted account's data. Additive.
ALTER TABLE "User" ADD COLUMN "dataPurgedAt" TIMESTAMP(3);
