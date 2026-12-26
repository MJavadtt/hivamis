-- ADR-164: the system administrator may narrow the managing director's, deputy's and account manager's role
-- (and give it back in full with the grant '*'). Only the system administrator's own role is never granted.
-- No existing row is changed: no grant for these roles could exist before this migration.
ALTER TABLE "role_grants" DROP CONSTRAINT "role_grants_not_full_access";
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_not_fixed_role" CHECK ("roleCode" <> 'SUPER_ADMIN');
