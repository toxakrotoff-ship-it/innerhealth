-- Additive columns allow the previous app to keep writing during rollout.
SET lock_timeout = '5s';
ALTER TABLE "AnalyticsEvent" ADD COLUMN "isBot" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SalesTouch" ADD COLUMN "isBot" BOOLEAN NOT NULL DEFAULT false;

UPDATE "AnalyticsEvent" SET "isBot" = true
WHERE "userAgent" ~* 'headlesschrome|(google|bing|yandex|duckduck|gpt|apple|baidu|bytespider|telegram|twitter|petal|semrush|ahrefs|mj12|claude|dot|slack|discord|amazon|cc)bot\M|crawler|spider|lighthouse|yandex(metrika|renderresources|images|direct)|meta-externalagent|facebookexternalhit|vkshare|pagespeed insights';

-- Older batch events have no UA. Only propagate positive evidence within one scoped visit.
UPDATE "AnalyticsEvent" e SET "isBot" = true
WHERE NOT e."isBot" AND e."sessionId" LIKE 'v1-%'
AND EXISTS (SELECT 1 FROM "AnalyticsEvent" b WHERE b."isBot" AND b.brand=e.brand AND b."sessionId"=e."sessionId");

UPDATE "SalesTouch" s SET "isBot" = true
WHERE EXISTS (SELECT 1 FROM "AnalyticsEvent" b WHERE b."isBot" AND b.brand=s.brand AND b."sessionId"=s.visit);
RESET lock_timeout;
