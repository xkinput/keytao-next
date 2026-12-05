ALTER TABLE "sponsors" ADD COLUMN IF NOT EXISTS "userId" INTEGER;

CREATE INDEX IF NOT EXISTS "sponsors_userId_idx" ON "sponsors"("userId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'sponsors_userId_fkey' AND conrelid = '"sponsors"'::regclass
  ) THEN
    ALTER TABLE "sponsors" ADD CONSTRAINT "sponsors_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END;
$$;
