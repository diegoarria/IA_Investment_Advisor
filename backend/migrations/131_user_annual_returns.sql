-- Perfil — Rendimientos anuales del usuario.
-- Diego, 2026-12-15: dentro de "Perfil", el usuario puede registrar el
-- rendimiento (%) de CADA año en el que ha invertido, incluyendo años
-- pasados (p.ej. si empezó en 2012, puede cargar 2012..hoy), y la app
-- calcula el rendimiento anual promedio sobre ese período.
--
-- Una fila por (user_id, year) — el usuario edita/reemplaza el valor de
-- un año ya cargado en vez de acumular duplicados. return_pct es un
-- NUMERIC (no float) para evitar el típico error de redondeo binario en
-- un valor que el usuario ve y edita tal cual lo tecleó.
--
-- Aplicada a producción, 2026-12-15.
--
-- Mismo patrón RLS ya usado en user_radar_theses (migración 127): toda
-- escritura real ocurre vía el service role del backend
-- (get_fresh_supabase(), con el token del request — ver
-- app/services/annual_returns_service.py), con user_id SIEMPRE derivado
-- del token verificado (get_current_user_id), nunca aceptado del
-- cliente. La política RLS es la segunda capa de defensa.

CREATE TABLE IF NOT EXISTS user_annual_returns (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  year        INTEGER NOT NULL,
  return_pct  NUMERIC(8,3) NOT NULL,
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, year)
);

CREATE INDEX IF NOT EXISTS idx_user_annual_returns_user ON user_annual_returns(user_id);

ALTER TABLE user_annual_returns ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own annual returns" ON user_annual_returns
  FOR ALL USING (auth.uid() = user_id);
