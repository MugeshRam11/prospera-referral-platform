BEGIN;
ALTER TABLE "agency_invitations" RENAME COLUMN "invite_token" TO "token_hash";
ALTER INDEX "agency_invitations_invite_token_key" RENAME TO "agency_invitations_token_hash_key";
UPDATE "agency_invitations" SET "token_hash" = encode(sha256(convert_to("token_hash", 'UTF8')), 'hex');
ALTER TABLE "agency_invitations"
  ALTER COLUMN "agency_id" DROP NOT NULL,
  ADD COLUMN "purpose" varchar(32) NOT NULL DEFAULT 'AGENCY_MEMBER',
  ADD COLUMN "enrollment_hash" varchar(64) UNIQUE,
  ADD COLUMN "enrollment_expires_at" timestamptz,
  ADD COLUMN "redeemed_user_id" uuid UNIQUE REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT invitation_scope CHECK (
    (purpose = 'AGENCY_MEMBER' AND agency_id IS NOT NULL) OR
    (purpose IN ('FREELANCER','AGENCY_OWNER') AND agency_id IS NULL)
  );
COMMIT;
