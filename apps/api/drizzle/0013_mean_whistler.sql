-- Bind the selected ZIP role-card profile and timeline to each chat session.
DROP INDEX IF EXISTS "chat_sessions_active_free_unique";
--> statement-breakpoint
DROP INDEX IF EXISTS "chat_sessions_active_script_unique";
--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "roleplay_profile_id" varchar(64);
--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "roleplay_story_time_id" varchar(64);
--> statement-breakpoint
UPDATE "chat_sessions" AS session
SET
  "roleplay_profile_id" = 'free_user',
  "roleplay_story_time_id" = CASE character."agent_id"
    WHEN 'role-yisa' THEN 'opening_2000'
    WHEN 'role-aoding' THEN 'river_2001_2004'
    WHEN 'role-chengyuhuai' THEN 'opening_2000'
    WHEN 'role-chengzouliu' THEN 'opening_2000'
    WHEN 'role-miaohongmo' THEN 'opening_2000'
    WHEN 'role-qiangqingci' THEN 'marriage_2000_2004'
    WHEN 'role-jiangbojia' THEN 'opening_2000'
    WHEN 'role-aqi' THEN 'love_2000_2002'
    WHEN 'role-dailila' THEN 'opening_2000'
  END
FROM "characters" AS character
WHERE character."id" = session."character_id"
  AND character."agent_id" IN (
    'role-yisa', 'role-aoding', 'role-chengyuhuai', 'role-chengzouliu',
    'role-miaohongmo', 'role-qiangqingci', 'role-jiangbojia', 'role-aqi', 'role-dailila'
  );
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_sessions_active_free_unique"
  ON "chat_sessions" (
    "user_id", "character_id", "mode",
    COALESCE("roleplay_profile_id", ''), COALESCE("roleplay_story_time_id", '')
  )
  WHERE "status" = 'active' AND "mode" = 'free';
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_sessions_active_script_unique"
  ON "chat_sessions" (
    "user_id", "character_id", "mode", "script_id",
    COALESCE("roleplay_profile_id", ''), COALESCE("roleplay_story_time_id", '')
  )
  WHERE "status" = 'active' AND "mode" = 'script';
