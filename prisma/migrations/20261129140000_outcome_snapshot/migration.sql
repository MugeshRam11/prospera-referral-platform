-- Freeze the amount used for clearance. This records eligibility for review only.
CREATE FUNCTION prospera_commission_outcome() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE terms jsonb; partner boolean; amount numeric(12,2); quote_currency varchar;
BEGIN
 IF OLD.status='WON' OR NEW.status<>'WON' THEN RETURN NEW; END IF;
 IF NEW.actual_deal_value IS NULL OR NEW.actual_deal_value<=0 THEN RAISE EXCEPTION 'Agreed outcome value required'; END IF;
 SELECT commission_terms,currency INTO terms,quote_currency FROM referral_quotations
 WHERE lead_id=NEW.id AND status='QUOTED' ORDER BY version DESC LIMIT 1;
 terms := coalesce(terms,NEW.commission_terms);
 SELECT role='REFERRAL_PARTNER' INTO partner FROM users WHERE id=NEW.partner_id;
 IF terms IS NOT NULL AND terms->>'currency'=NEW.currency THEN
   IF terms->>'ruleType'='FIXED' THEN amount := (terms->>(CASE WHEN partner THEN 'fixedPartner' ELSE 'fixedAgent' END))::numeric;
   ELSE amount := round(NEW.actual_deal_value*(terms->>(CASE WHEN partner THEN 'partnerBps' ELSE 'agentBps' END))::numeric/10000,2); END IF;
 END IF;
 INSERT INTO audit_logs(id,entity_type,entity_id,action,new_values,created_at)
 VALUES(gen_random_uuid(),'LEAD',NEW.id,'COMMISSION_OUTCOME_RECORDED',
 jsonb_build_object('amount',amount::text,'currency',NEW.currency,'ruleVersion',terms->'version',
 'eligibility','OUTCOME_RECORDED_PENDING_CLEARANCE','ruleTerms',terms,'agreedValue',NEW.actual_deal_value::text),now());
 RETURN NEW;
END $$;
CREATE TRIGGER freeze_commission_outcome AFTER UPDATE OF status ON leads FOR EACH ROW EXECUTE FUNCTION prospera_commission_outcome();
