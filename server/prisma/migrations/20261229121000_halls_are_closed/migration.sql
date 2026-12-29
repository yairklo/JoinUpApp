-- The imported venue list left the default type (OPEN) on indoor halls, so "אולם ספורט - ..." was
-- shown and filtered as an open-air court. A name that starts with "אולם" (hall) is indoors.
UPDATE "Field" SET type = 'CLOSED', "updatedAt" = NOW()
WHERE type = 'OPEN' AND (name = 'אולם' OR name LIKE 'אולם %');
