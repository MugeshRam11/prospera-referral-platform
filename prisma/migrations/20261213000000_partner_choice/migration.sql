BEGIN;
ALTER TABLE "agency_invitations"
  ALTER COLUMN "email" DROP NOT NULL,
  DROP CONSTRAINT invitation_scope,
  ADD CONSTRAINT invitation_scope CHECK (
    (purpose = 'AGENCY_MEMBER' AND agency_id IS NOT NULL AND email IS NOT NULL) OR
    (purpose IN ('FREELANCER','AGENCY_OWNER') AND agency_id IS NULL AND email IS NOT NULL) OR
    (purpose = 'PARTNER_CHOICE' AND agency_id IS NULL AND email IS NULL AND status <> 'ACCEPTED')
  );
COMMIT;
