-- Weather inputs and irrigation decision history.
CREATE TABLE weather_forecasts (
  id           BIGSERIAL PRIMARY KEY,
  fetched_at   TIMESTAMPTZ NOT NULL UNIQUE,
  period_start TIMESTAMPTZ,
  period_end   TIMESTAMPTZ,
  rain_samples JSONB NOT NULL CHECK (jsonb_typeof(rain_samples) = 'array'),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((period_start IS NULL AND period_end IS NULL) OR period_end >= period_start)
);
CREATE TABLE weather_decisions (
  id                  BIGSERIAL PRIMARY KEY,
  event_id            UUID NOT NULL UNIQUE,
  mode                TEXT NOT NULL CHECK (mode IN ('disabled','observe','enabled')),
  forecast_status     TEXT NOT NULL CHECK (forecast_status IN ('disabled','unavailable','fresh','stale')),
  forecast_fetched_at TIMESTAMPTZ,
  recommendation      TEXT NOT NULL CHECK (recommendation IN ('threshold','defer')),
  reason              TEXT NOT NULL,
  defer_until         TIMESTAMPTZ,
  evaluated_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX weather_decisions_evaluated_idx ON weather_decisions (evaluated_at DESC NULLS LAST, id DESC);
CREATE INDEX weather_decisions_forecast_idx ON weather_decisions (forecast_fetched_at DESC);
