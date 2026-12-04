CREATE TABLE "security_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target_id" text NOT NULL,
	"outcome" text NOT NULL,
	"source" text DEFAULT 'system' NOT NULL,
	"ip_hash" text,
	"user_agent_hash" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "security_audit_identifiers_bounded" CHECK (length("security_audit"."actor") BETWEEN 1 AND 128 AND length("security_audit"."target_id") BETWEEN 1 AND 128 AND length("security_audit"."action") BETWEEN 1 AND 96),
	CONSTRAINT "security_audit_outcome_valid" CHECK ("security_audit"."outcome" IN ('ATTEMPT', 'SUCCESS', 'FAILURE', 'DENIED', 'DEFERRED')),
	CONSTRAINT "security_audit_source_valid" CHECK ("security_audit"."source" IN ('http', 'database', 'system')),
	CONSTRAINT "security_audit_hashes_valid" CHECK (("security_audit"."ip_hash" IS NULL OR "security_audit"."ip_hash" ~ '^[a-f0-9]{64}$') AND ("security_audit"."user_agent_hash" IS NULL OR "security_audit"."user_agent_hash" ~ '^[a-f0-9]{64}$'))
);
--> statement-breakpoint
CREATE INDEX "security_audit_actor_at_idx" ON "security_audit" USING btree ("actor","at");--> statement-breakpoint
CREATE INDEX "security_audit_target_at_idx" ON "security_audit" USING btree ("target_id","at");--> statement-breakpoint
CREATE INDEX "security_audit_action_at_idx" ON "security_audit" USING btree ("action","at");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION countersign_security_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'security_audit is append-only' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER security_audit_no_rewrite BEFORE UPDATE OR DELETE ON security_audit
FOR EACH ROW EXECUTE FUNCTION countersign_security_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER security_audit_no_truncate BEFORE TRUNCATE ON security_audit
FOR EACH STATEMENT EXECUTE FUNCTION countersign_security_audit_immutable();
--> statement-breakpoint
-- These facts are committed in the same transaction as the corresponding state change. The HTTP
-- companion events carry request hashes and outcomes; triggers cannot see a browser's headers.
CREATE OR REPLACE FUNCTION countersign_security_fact() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  j jsonb := to_jsonb(NEW);
  previous jsonb;
  event_action text;
  event_actor text;
  event_target text;
  event_outcome text := 'SUCCESS';
BEGIN
  IF TG_OP = 'UPDATE' THEN previous := to_jsonb(OLD); END IF;
  event_target := j->>'id';
  event_actor := coalesce(j->>'user_id', 'system:database');
  CASE TG_TABLE_NAME
    WHEN 'devices' THEN event_action := 'device.enrol';
    WHEN 'webauthn_credentials' THEN
      event_action := CASE WHEN TG_OP = 'INSERT' THEN 'passkey.enrol' ELSE 'passkey.step_up' END;
      event_target := j->>'device_id';
    WHEN 'paypal_wallets' THEN
      IF TG_OP = 'INSERT' THEN event_action := 'wallet.save';
      ELSIF j->>'status' IS DISTINCT FROM previous->>'status' THEN
        event_action := CASE WHEN j->>'status' = 'DELETED' THEN 'wallet.remove' ELSE 'wallet.save' END;
      END IF;
    WHEN 'mandates' THEN
      IF TG_OP = 'INSERT' THEN event_action := 'mandate.finalize';
      ELSIF j->>'status' = 'REVOKED' AND j->>'status' IS DISTINCT FROM previous->>'status' THEN event_action := 'mandate.revoke'; END IF;
    WHEN 'orders' THEN
      event_action := 'order.create';
      SELECT agent_id INTO event_actor FROM checkout_attempts WHERE id = j->>'attempt_id';
    WHEN 'captures' THEN
      IF TG_OP = 'INSERT' OR j->>'status' IS DISTINCT FROM previous->>'status' THEN event_action := 'order.capture'; END IF;
      event_target := j->>'order_id';
      SELECT m.owner_user_id INTO event_actor FROM orders o JOIN merchants m ON m.id = o.merchant_id WHERE o.id = event_target;
      event_outcome := CASE WHEN j->>'status' = 'COMPLETED' THEN 'SUCCESS' WHEN j->>'status' = 'PENDING' THEN 'DEFERRED' ELSE 'FAILURE' END;
    WHEN 'refunds' THEN
      IF TG_OP = 'INSERT' OR j->>'status' IS DISTINCT FROM previous->>'status' THEN event_action := 'order.refund'; END IF;
      SELECT c.order_id, m.owner_user_id INTO event_target, event_actor FROM captures c JOIN orders o ON o.id = c.order_id JOIN merchants m ON m.id = o.merchant_id WHERE c.id = j->>'capture_id';
      event_outcome := CASE WHEN j->>'status' = 'COMPLETED' THEN 'SUCCESS' WHEN j->>'status' = 'PENDING' THEN 'DEFERRED' ELSE 'FAILURE' END;
    WHEN 'authorizations' THEN
      IF j->>'status' = 'VOIDED' AND j->>'status' IS DISTINCT FROM previous->>'status' THEN event_action := 'order.void'; END IF;
      event_target := j->>'order_id';
      SELECT m.owner_user_id INTO event_actor FROM orders o JOIN merchants m ON m.id = o.merchant_id WHERE o.id = event_target;
    WHEN 'webhook_events' THEN
      event_actor := 'paypal:webhook'; event_target := j->>'paypal_event_id';
      IF TG_OP = 'INSERT' THEN event_action := 'webhook.receipt'; event_outcome := 'ATTEMPT';
      ELSIF j->>'verified' IS DISTINCT FROM previous->>'verified' OR j->>'error' IS DISTINCT FROM previous->>'error' THEN
        event_action := 'webhook.verification';
        event_outcome := CASE j->>'verified' WHEN 'VERIFIED' THEN 'SUCCESS' WHEN 'FAILED' THEN 'DENIED' ELSE 'DEFERRED' END;
      END IF;
    WHEN 'disputes' THEN
      IF (j->>'router_trace' IS NOT NULL OR j->>'liability' IS NOT NULL) AND (j->'router_trace' IS DISTINCT FROM previous->'router_trace' OR j->>'liability' IS DISTINCT FROM previous->>'liability') THEN event_action := 'defender.decision'; END IF;
      event_actor := 'system:defender';
  END CASE;
  IF event_action IS NOT NULL THEN
    INSERT INTO security_audit(actor, action, target_id, outcome, source)
      VALUES(left(coalesce(event_actor, 'system:database'),128), event_action, left(event_target,128), event_outcome, 'database');
    IF event_action = 'mandate.finalize' THEN
      INSERT INTO security_audit(actor, action, target_id, outcome, source)
        VALUES(left(event_actor,128), 'mandate.sign', left(event_target,128), 'SUCCESS', 'database');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER security_devices AFTER INSERT ON devices FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_passkeys AFTER INSERT OR UPDATE ON webauthn_credentials FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_wallets AFTER INSERT OR UPDATE ON paypal_wallets FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_mandates AFTER INSERT OR UPDATE ON mandates FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_orders AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_captures AFTER INSERT OR UPDATE ON captures FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_refunds AFTER INSERT OR UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_voids AFTER INSERT OR UPDATE ON authorizations FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_webhooks AFTER INSERT OR UPDATE ON webhook_events FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
--> statement-breakpoint
CREATE TRIGGER security_defender AFTER INSERT OR UPDATE ON disputes FOR EACH ROW EXECUTE FUNCTION countersign_security_fact();
