-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "replacedAt" TIMESTAMPTZ(3),
ADD COLUMN     "replacedById" UUID;

-- CreateIndex
CREATE INDEX "Transaction_replacedById_idx" ON "Transaction"("replacedById");

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ADR 0037 : une saisie manuelle en double d'une ligne de la banque est « remplacée » par elle. Elle n'est pas effacée
-- (l'historique des écritures et des rattachements la désigne), mais elle sort des listes et des calculs. Les garanties
-- sont ici, pas dans l'application.
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_replacement_consistent"
    CHECK (("replacedById" IS NULL) = ("replacedAt" IS NULL));

CREATE FUNCTION transaction_replacement_guard() RETURNS trigger AS $$
DECLARE
    target "Transaction"%ROWTYPE;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."replacedById" IS NOT NULL THEN
            RAISE EXCEPTION 'Un mouvement ne naît pas remplacé';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."replacedById" IS NOT NULL THEN
        RAISE EXCEPTION 'Ce mouvement a été remplacé par la ligne de la banque : il ne change plus';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    IF NEW."replacedById" IS NULL THEN
        RETURN NEW;
    END IF;

    IF OLD."origin" <> 'MANUAL' OR OLD."externalId" IS NOT NULL THEN
        RAISE EXCEPTION 'Seule une saisie manuelle, sans identifiant bancaire, peut être remplacée';
    END IF;
    SELECT * INTO target FROM "Transaction" WHERE "id" = NEW."replacedById" FOR SHARE;
    IF target."id" = OLD."id" OR target."financialAccountId" <> OLD."financialAccountId"
        OR target."externalId" IS NULL OR target."replacedById" IS NOT NULL
        OR sign(target."amount") <> sign(OLD."amount") THEN
        RAISE EXCEPTION 'Le mouvement de remplacement doit être une ligne de la banque, du même compte et de même sens';
    END IF;
    IF NEW."amount" <> OLD."amount" OR NEW."operationDate" <> OLD."operationDate" THEN
        RAISE EXCEPTION 'Le montant et la date d''un mouvement remplacé ne changent pas';
    END IF;
    IF NEW."reconciliationId" IS NOT NULL THEN
        RAISE EXCEPTION 'Un mouvement pointé dans une vérification avec la banque ne se remplace pas';
    END IF;
    IF EXISTS (SELECT 1 FROM "TreasuryMatch" WHERE "transactionId" = OLD."id" AND "status" = 'ACTIVE') THEN
        RAISE EXCEPTION 'Un mouvement encore relié à une écriture ne se remplace pas';
    END IF;
    IF EXISTS (SELECT 1 FROM "Transfer" WHERE OLD."id" IN ("outTransactionId", "inTransactionId")) THEN
        RAISE EXCEPTION 'Un mouvement d''un virement ne se remplace pas';
    END IF;
    IF transaction_allocated_total(OLD."id") <> 0 THEN
        RAISE EXCEPTION 'Un mouvement encore rattaché à une cotisation ou à une subvention ne se remplace pas';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Transaction_replacement_guard" BEFORE INSERT OR UPDATE OR DELETE ON "Transaction"
    FOR EACH ROW EXECUTE FUNCTION transaction_replacement_guard();

-- Plus rien ne se rattache à un mouvement remplacé. Le verrou partagé fait attendre (ou refuser) un remplacement
-- concurrent jusqu'à la fin du rattachement.
CREATE FUNCTION replaced_transaction_forbidden() RETURNS trigger AS $$
DECLARE
    ids uuid[];
BEGIN
    IF TG_TABLE_NAME = 'Transfer' THEN
        ids := ARRAY[NEW."outTransactionId", NEW."inTransactionId"];
    ELSE
        ids := ARRAY[NEW."transactionId"];
    END IF;
    PERFORM 1 FROM "Transaction" WHERE "id" = ANY(ids) FOR SHARE;
    IF EXISTS (SELECT 1 FROM "Transaction" WHERE "id" = ANY(ids) AND "replacedById" IS NOT NULL) THEN
        RAISE EXCEPTION 'Ce mouvement a été remplacé par la ligne de la banque : rattachez celle-ci';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "TreasuryMatch_not_replaced" BEFORE INSERT ON "TreasuryMatch"
    FOR EACH ROW EXECUTE FUNCTION replaced_transaction_forbidden();
CREATE TRIGGER "Transfer_not_replaced" BEFORE INSERT ON "Transfer"
    FOR EACH ROW EXECUTE FUNCTION replaced_transaction_forbidden();
CREATE TRIGGER "PaymentAllocation_not_replaced" BEFORE INSERT ON "PaymentAllocation"
    FOR EACH ROW EXECUTE FUNCTION replaced_transaction_forbidden();
CREATE TRIGGER "GrantPayment_not_replaced" BEFORE INSERT ON "GrantPayment"
    FOR EACH ROW EXECUTE FUNCTION replaced_transaction_forbidden();
CREATE TRIGGER "ReimbursementPayment_not_replaced" BEFORE INSERT ON "ReimbursementPayment"
    FOR EACH ROW EXECUTE FUNCTION replaced_transaction_forbidden();

-- Un remboursement enregistré reste immuable, à une exception : il suit la ligne de la banque qui remplace son mouvement
-- (de même montant, vérifié ci-dessous), avec l'écriture qui la comptabilise désormais.
CREATE OR REPLACE FUNCTION reimbursement_payment_guard() RETURNS trigger AS $$
DECLARE
    request_row "ReimbursementRequest"%ROWTYPE;
    movement numeric;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Un remboursement enregistré ne se modifie ni ne se supprime';
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW."id" <> OLD."id" OR NEW."requestId" <> OLD."requestId" OR NEW."createdAt" <> OLD."createdAt"
            OR NEW."createdBy" <> OLD."createdBy" OR NEW."transactionId" = OLD."transactionId"
            OR NOT EXISTS (SELECT 1 FROM "Transaction" WHERE "id" = OLD."transactionId" AND "replacedById" = NEW."transactionId") THEN
            RAISE EXCEPTION 'Un remboursement enregistré ne se modifie ni ne se supprime';
        END IF;
    END IF;
    SELECT * INTO request_row FROM "ReimbursementRequest" WHERE "id" = NEW."requestId";
    IF request_row."status" IS DISTINCT FROM 'PAID' THEN
        RAISE EXCEPTION 'Le remboursement s''enregistre quand la demande passe à remboursée';
    END IF;
    SELECT "amount" INTO movement FROM "Transaction" WHERE "id" = NEW."transactionId";
    IF movement IS NULL OR movement <> -request_row."amount" THEN
        RAISE EXCEPTION 'Le mouvement bancaire doit être une sortie d''argent du même montant que la demande';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
