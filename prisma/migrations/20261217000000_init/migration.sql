CREATE TABLE "Token" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "label" TEXT NOT NULL,
    "login" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "Repo" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "tokenId" INTEGER NOT NULL,
    "fullName" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "private" BOOLEAN NOT NULL,
    CONSTRAINT "Repo_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "Token" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "Deployment" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "tokenId" INTEGER NOT NULL,
    "owner" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "packageName" TEXT NOT NULL,
    "containerName" TEXT NOT NULL,
    "trackMode" TEXT NOT NULL,
    "trackTag" TEXT NOT NULL DEFAULT 'latest',
    "autoDeploy" BOOLEAN NOT NULL DEFAULT false,
    "config" TEXT NOT NULL,
    "currentDigest" TEXT,
    "currentTags" TEXT,
    "latestDigest" TEXT,
    "latestTags" TEXT,
    "failedDigest" TEXT,
    "lastError" TEXT,
    "lastCheckedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Deployment_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "Token" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "Event" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "deploymentId" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "tags" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Event_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Repo_tokenId_fullName_key" ON "Repo"("tokenId", "fullName");
CREATE UNIQUE INDEX "Deployment_containerName_key" ON "Deployment"("containerName");
