ALTER TABLE commission_rules ADD COLUMN package_id uuid REFERENCES service_packages(id),
 ADD COLUMN currency varchar(3) NOT NULL DEFAULT 'AED';
ALTER TABLE leads ALTER COLUMN expected_deal_value DROP NOT NULL, ADD COLUMN commission_terms jsonb;
CREATE TABLE referral_quotations (
 id uuid PRIMARY KEY, lead_id uuid NOT NULL REFERENCES leads ON DELETE CASCADE,
 version integer NOT NULL, status varchar(30) NOT NULL, items jsonb NOT NULL,
 currency varchar(3) NOT NULL, total numeric(12,2), commission_estimate numeric(12,2),
 commission_terms jsonb, message text, actor_id uuid NOT NULL REFERENCES users,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(lead_id,version)
);

-- Record intake atomically with the referral. Reassignment does not enqueue another create.
CREATE FUNCTION prospera_intake_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status = 'SUBMITTED' AND NEW.consent_at IS NOT NULL AND
    (NEW.originating_agency_id IS NULL OR NEW.agency_review_stage = 'AGENCY_APPROVED') THEN
   INSERT INTO crm_sync_events(id, lead_id, direction, event_type, idempotency_key, status, updated_at)
   VALUES(gen_random_uuid(), NEW.id, 'OUTBOUND','LEAD_CREATE','outbound-lead-create:' || NEW.id,'PENDING',now())
   ON CONFLICT (idempotency_key) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER record_intake AFTER INSERT OR UPDATE OF status ON leads
FOR EACH ROW EXECUTE FUNCTION prospera_intake_event();

CREATE FUNCTION prospect_commission_terms(service uuid, package uuid, property uuid, deal numeric, iso varchar, as_of date)
RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT jsonb_build_object('ruleId',id,'version',version,'ruleType',rule_type,
 'currency',currency,'partnerBps',partner_commission_bps,'agentBps',agent_commission_bps,
 'fixedPartner',fixed_partner_amount::text,'fixedAgent',fixed_agent_amount::text,'conditions',eligibility_conditions)
 FROM commission_rules WHERE is_active AND currency=iso AND valid_from<=as_of AND (valid_until IS NULL OR valid_until>=as_of)
 AND (service_id IS NULL OR service_id=service) AND (package_id IS NULL OR package_id=package)
 AND (property_listing_id IS NULL OR property_listing_id=property) AND min_deal_value<=deal AND (max_deal_value IS NULL OR max_deal_value>=deal)
 ORDER BY (property_listing_id IS NOT NULL) DESC,(package_id IS NOT NULL) DESC,(service_id IS NOT NULL) DESC,valid_from DESC,id LIMIT 1),
 (SELECT jsonb_build_object('ruleType','PERCENTAGE','currency',iso,'partnerBps',default_partner_commission_bps,'agentBps',default_agent_commission_bps)
 FROM services WHERE id=service AND deal IS NOT NULL))
$$;
CREATE FUNCTION prospera_validate_referral() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND (NEW.partner_id IS DISTINCT FROM OLD.partner_id OR NEW.originating_agency_id IS DISTINCT FROM OLD.originating_agency_id) THEN
   RAISE EXCEPTION 'Referral attribution is immutable';
 END IF;
 IF NEW.property_listing_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.property_listing_id IS DISTINCT FROM OLD.property_listing_id OR (OLD.consent_at IS NULL AND NEW.consent_at IS NOT NULL)) THEN
   IF NOT EXISTS(SELECT 1 FROM property_listings WHERE id=NEW.property_listing_id AND status='PUBLISHED') THEN
     RAISE EXCEPTION 'Property is unavailable';
   END IF;
 END IF;
 IF NEW.package_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.package_id IS DISTINCT FROM OLD.package_id) AND NOT EXISTS
   (SELECT 1 FROM service_packages WHERE id=NEW.package_id AND service_id=NEW.service_id AND is_active) THEN
   RAISE EXCEPTION 'Package is unavailable for this service';
 END IF;
 IF NEW.consent_at IS NOT NULL AND NEW.expected_deal_value IS NOT NULL AND (TG_OP='INSERT' OR OLD.consent_at IS NULL) THEN
   NEW.commission_terms := prospect_commission_terms(NEW.service_id,NEW.package_id,NEW.property_listing_id,NEW.expected_deal_value,NEW.currency,CURRENT_DATE);
   NEW.commission_rule_id := (NEW.commission_terms->>'ruleId')::uuid;
   NEW.commission_rule_version := (NEW.commission_terms->>'version')::integer;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_business_referral BEFORE INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION prospera_validate_referral();
