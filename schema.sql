-- ====================================================================
-- Project 11: Open Banking PSD2 Multi-Bank Treasury & Liquidity Sweeper
-- Database Schema Specification (schema.sql)
-- Supported Platforms: PostgreSQL (Supabase, Neon, Railway, Docker)
-- ====================================================================

CREATE TABLE IF NOT EXISTS treasury_liquidity_sweeps (
    sweep_id VARCHAR(64) PRIMARY KEY,
    source_iban VARCHAR(34) NOT NULL,
    target_iban VARCHAR(34) NOT NULL,
    target_bic VARCHAR(11) NOT NULL,
    routing_valid BOOLEAN NOT NULL,
    sweep_amount_cents BIGINT NOT NULL,
    fx_converted_usd_cents BIGINT NOT NULL,
    projected_overnight_bps NUMERIC(6, 2) NOT NULL,
    net_yield_cents BIGINT NOT NULL,
    treasurer_phone_e164 VARCHAR(20) NOT NULL,
    treasurer_email VARCHAR(128) NOT NULL,
    sweep_status VARCHAR(32) NOT NULL CHECK (sweep_status IN ('SWEPT_SETTLED', 'HELD_NEGATIVE_YIELD', 'TREASURER_DECLINED', 'RECON_FAILED')),
    value_date_utc TIMESTAMPTZ NOT NULL,
    processed_at_utc TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS open_banking_api_telemetry (
    telemetry_id SERIAL PRIMARY KEY,
    sweep_id VARCHAR(64) NOT NULL,
    http_method VARCHAR(10) NOT NULL,
    endpoint_path VARCHAR(255) NOT NULL,
    http_status_code INT NOT NULL,
    latency_ms INT NOT NULL,
    failover_used BOOLEAN DEFAULT FALSE,
    recorded_at_utc TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS treasury_dead_letter_queue (
    dlq_id SERIAL PRIMARY KEY,
    sweep_id VARCHAR(64),
    error_classification VARCHAR(64) NOT NULL,
    http_status_code INT,
    raw_payload JSONB NOT NULL,
    error_message TEXT NOT NULL,
    retry_attempts INT DEFAULT 0,
    quarantined_at_utc TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_treasury_status ON treasury_liquidity_sweeps (sweep_status);
CREATE INDEX IF NOT EXISTS idx_treasury_dlq_class ON treasury_dead_letter_queue (error_classification);
CREATE INDEX IF NOT EXISTS idx_treasury_telemetry_sweep ON open_banking_api_telemetry (sweep_id);
