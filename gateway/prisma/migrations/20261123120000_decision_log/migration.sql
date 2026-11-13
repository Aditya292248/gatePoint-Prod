-- CreateTable
CREATE TABLE "DecisionLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "seq" BIGINT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "prevHash" TEXT NOT NULL,
    "hash" TEXT NOT NULL,

    CONSTRAINT "DecisionLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DecisionLog_tenantId_seq_key" ON "DecisionLog"("tenantId", "seq");


-- The decision log is append-only: rows can be inserted, never changed or removed. Prisma
-- does not model triggers, so these are invisible to `prisma migrate diff`. A database owner
-- can still disable them; the hash chain (and later signed checkpoints) catches that.
CREATE FUNCTION "decision_log_reject_change"() RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'DecisionLog is append-only: % is not allowed', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "DecisionLog_append_only"
    BEFORE UPDATE OR DELETE ON "DecisionLog"
    FOR EACH ROW EXECUTE FUNCTION "decision_log_reject_change"();

CREATE TRIGGER "DecisionLog_no_truncate"
    BEFORE TRUNCATE ON "DecisionLog"
    FOR EACH STATEMENT EXECUTE FUNCTION "decision_log_reject_change"();
