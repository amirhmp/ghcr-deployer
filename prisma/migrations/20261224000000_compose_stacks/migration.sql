-- Run settings from the old form are replaced by an uploaded compose file and .env file.
ALTER TABLE "Deployment" DROP COLUMN "config";
ALTER TABLE "Deployment" ADD COLUMN "stack" TEXT;
ALTER TABLE "Deployment" ADD COLUMN "appliedStack" TEXT;
