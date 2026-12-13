ALTER TABLE sessions ADD COLUMN mfa_verified_at timestamptz;
ALTER TABLE users ADD COLUMN phone_verified_at timestamptz, ADD COLUMN last_mfa_step integer;
ALTER TABLE otp_challenges
  ADD COLUMN channel varchar(8) NOT NULL DEFAULT 'EMAIL',
  ADD COLUMN invitation_id uuid,
  ADD COLUMN enrollment_hash varchar(64),
  ADD COLUMN destination_hash varchar(64),
  ADD COLUMN delivery_state varchar(16) NOT NULL DEFAULT 'LEGACY',
  ADD COLUMN provider_id varchar(255),
  ADD COLUMN verified_at timestamptz;
CREATE INDEX otp_challenges_invitation_id_channel_created_at_idx ON otp_challenges(invitation_id, channel, created_at);
CREATE INDEX otp_challenges_destination_hash_channel_created_at_idx ON otp_challenges(destination_hash, channel, created_at);
CREATE INDEX otp_challenges_ip_address_channel_created_at_idx ON otp_challenges(ip_address, channel, created_at);
CREATE INDEX otp_challenges_provider_id_idx ON otp_challenges(provider_id);

ALTER TYPE "OtpPurpose" ADD VALUE IF NOT EXISTS 'CONTACT_CHANGE';
CREATE TABLE auth_request_buckets (key varchar(64) PRIMARY KEY, expires_at timestamptz NOT NULL, hits integer NOT NULL);
CREATE INDEX auth_request_buckets_expires_at_idx ON auth_request_buckets(expires_at);
CREATE INDEX otp_challenges_enrollment_hash_channel_created_at_idx ON otp_challenges(enrollment_hash, channel, created_at);
CREATE INDEX otp_challenges_user_id_channel_created_at_idx ON otp_challenges(user_id, channel, created_at);
CREATE INDEX otp_challenges_channel_created_at_idx ON otp_challenges(channel, created_at);
