-- Names saved before the API started tidying them ("sai") were stored as
-- typed. Apply the same rule as lib/profile/tidyName.ts to those rows: trim,
-- collapse spaces and capitalise each word, but only when the name is all
-- lower case, so deliberate casing ("deVries", "McKay") is left alone.
UPDATE "users"
SET "firstName" = initcap(regexp_replace(btrim("firstName"), '\s+', ' ', 'g'))
WHERE "firstName" IS NOT NULL
  AND "firstName" = lower("firstName")
  AND "firstName" <> initcap(regexp_replace(btrim("firstName"), '\s+', ' ', 'g'));

UPDATE "users"
SET "fullName" = initcap(regexp_replace(btrim("fullName"), '\s+', ' ', 'g'))
WHERE "fullName" <> ''
  AND "fullName" = lower("fullName")
  AND "fullName" <> initcap(regexp_replace(btrim("fullName"), '\s+', ' ', 'g'));
