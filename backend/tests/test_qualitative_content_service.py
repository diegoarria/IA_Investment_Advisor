"""
qualitative_content_service.py — editorial (business model / moat / risks)
content for Radar fichas, backed by company_qualitative_content (migrations
123/124/125). Real logic under test against a fake Supabase that enforces
the same partial-unique-index invariant (at most one is_current=True per
ticker) the real migration does, so these catch a real service bug, not
just a mock bug.
"""
import asyncio
import uuid

import app.services.qualitative_content_service as qcs
import app.core.cache as cache_mod


def _run(coro):
    return asyncio.run(coro)


def _clear_cache():
    cache_mod._mem.clear()


VALID_MOAT = [{
    "type": "scale", "explanation": "Distribución por defecto en la mayoría de navegadores y dispositivos móviles.",
    "evidence": "Acuerdos de distribución divulgados en el 10-K de la compañía.",
    "weakening_factors": "Litigio antimonopolio activo.",
    "source_name": "10-K más reciente disponible", "source_document_date": None,
    "source_accessed_at": None, "confidence": "alta",
}]

VALID_RISKS = [
    {"category": "regulacion", "fact_type": "hecho", "explanation": "Litigios antimonopolio activos en EE.UU. y la UE.",
     "evidence": "Casos judiciales públicos documentados.", "watch_indicator": "Fallos y apelaciones.",
     "uncertainty": "Resultado aún no resuelto.", "source_name": "Registros judiciales públicos",
     "source_document_date": None, "source_accessed_at": None, "confidence": "alta"},
    {"category": "tecnologia_disrupcion", "fact_type": "interpretacion", "explanation": "La IA conversacional podría desplazar parte del volumen de búsqueda.",
     "evidence": "Crecimiento documentado en adopción de asistentes de IA.", "watch_indicator": "Métricas de volumen de búsqueda reportadas.",
     "uncertainty": "No está claro si canibaliza o complementa.", "source_name": "Tendencias de adopción observables",
     "source_document_date": None, "source_accessed_at": None, "confidence": "media"},
    {"category": "competencia", "fact_type": "escenario_hipotetico", "explanation": "Un fallo de separación forzada cambiaría la valuación combinada.",
     "evidence": "Precedente de litigios antimonopolio en la industria.", "watch_indicator": "Resoluciones judiciales.",
     "uncertainty": "Especulativo, sin certeza de ocurrencia.", "source_name": "Análisis propio",
     "source_document_date": None, "source_accessed_at": None, "confidence": "baja"},
]


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db):
        self.db = db
        self._filters: dict = {}
        self._order_field = None
        self._desc = False
        self._limit = None

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def order(self, field, desc=False):
        self._order_field = field
        self._desc = desc
        return self

    def limit(self, n):
        self._limit = n
        return self

    def insert(self, row):
        self._insert_row = dict(row)
        return self

    def update(self, data):
        self._update_data = dict(data)
        return self

    def execute(self):
        if hasattr(self, "_insert_row"):
            row = {**self._insert_row}
            row.setdefault("id", str(uuid.uuid4()))
            self.db.rows.append(row)
            return _FakeResult([row])
        rows = [r for r in self.db.rows if all(r.get(k) == v for k, v in self._filters.items())]
        if self._order_field:
            rows = sorted(rows, key=lambda r: r.get(self._order_field, 0), reverse=self._desc)
        if hasattr(self, "_update_data"):
            for r in rows:
                r.update(self._update_data)
            if self._limit:
                rows = rows[: self._limit]
            return _FakeResult(rows)
        if self._limit:
            rows = rows[: self._limit]
        return _FakeResult(rows)


class _FakeRpc:
    def __init__(self, db, fn_name, params):
        self.db = db
        self.fn_name = fn_name
        self.params = params

    def execute(self):
        assert self.fn_name == "publish_company_qualitative_content"
        p = self.params
        ticker = p["p_ticker"]
        current = [r for r in self.db.rows if r["ticker"] == ticker and r.get("is_current")]
        assert len(current) <= 1, "at most one is_current row per ticker before publish"
        next_version = (max((r["version"] for r in self.db.rows if r["ticker"] == ticker), default=0)) + 1
        for r in self.db.rows:
            if r["ticker"] == ticker and r.get("is_current"):
                r["is_current"] = False
        row = {
            "id": str(uuid.uuid4()), "ticker": ticker, "version": next_version,
            "review_status": "published", "is_current": True,
            "business_model_summary": p["p_business_model_summary"],
            "moat": p["p_moat"], "risks": p["p_risks"],
            "updated_by": p["p_updated_by"], "published_by": p["p_updated_by"],
            "last_updated_at": "2026-11-12T00:00:00Z",
            # Migration 126 (nullable, may be absent from an older caller's
            # params) and migration 128's 7 summary fields (same) — pass
            # through whatever the real RPC call sent, same honest-absence
            # default (None) a caller omitting them would get from Postgres.
            "leadership": p.get("p_leadership"),
            "industry": p.get("p_industry"),
            "business_model_summary_en": p.get("p_business_model_summary_en"),
            "sells_summary": p.get("p_sells_summary"),
            "sells_summary_en": p.get("p_sells_summary_en"),
            "customers_summary": p.get("p_customers_summary"),
            "customers_summary_en": p.get("p_customers_summary_en"),
            "moat_summary": p.get("p_moat_summary"),
            "moat_summary_en": p.get("p_moat_summary_en"),
        }
        self.db.rows.append(row)
        return _FakeResult(row)


class _FakeDB:
    def __init__(self):
        self.rows: list[dict] = []

    def table(self, name):
        assert name == "company_qualitative_content"
        return _FakeTable(self)

    def rpc(self, fn_name, params):
        return _FakeRpc(self, fn_name, params)


# ── read path ────────────────────────────────────────────────────────────

def test_published_current_content_is_returned(monkeypatch):
    db = _FakeDB()
    db.rows.append({
        "ticker": "GOOGL", "version": 1, "review_status": "published", "is_current": True,
        "business_model_summary": "Alphabet gana la mayoría de sus ingresos vendiendo publicidad digital.",
        "moat": VALID_MOAT, "risks": VALID_RISKS, "last_updated_at": "2026-11-12T00:00:00Z",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_qualitative_content("googl"))
    assert result is not None
    assert result["ticker"] == "GOOGL"
    assert len(result["moat"]) == 1


def test_draft_is_invisible_to_public_read(monkeypatch):
    db = _FakeDB()
    db.rows.append({
        "ticker": "COST", "version": 1, "review_status": "draft", "is_current": False,
        "business_model_summary": "x", "moat": VALID_MOAT, "risks": VALID_RISKS,
        "last_updated_at": "2026-11-12T00:00:00Z",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    assert _run(qcs.get_published_qualitative_content("COST")) is None


def test_reviewed_is_invisible_to_public_read(monkeypatch):
    db = _FakeDB()
    db.rows.append({
        "ticker": "JPM", "version": 1, "review_status": "reviewed", "is_current": False,
        "business_model_summary": "x", "moat": VALID_MOAT, "risks": VALID_RISKS,
        "last_updated_at": "2026-11-12T00:00:00Z",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    assert _run(qcs.get_published_qualitative_content("JPM")) is None


def test_dual_class_dot_ticker_resolves_to_hyphen_stored_row(monkeypatch):
    # BRK-B incident, 2026-11-30: every row in this table is keyed on the
    # hyphen form ("BRK-B", FMP/UNIVERSE convention), but a visitor can
    # reach a ticker through its common dot spelling ("BRK.B") via the
    # search box, a typed ticker, or a bookmarked URL. A bare .strip().upper()
    # left "BRK.B" as "BRK.B" forever, so it never matched the real
    # "BRK-B" row — the ticker was published, but useRadarJourneyQualifies
    # (driven by this exact read) silently always said no for anyone who
    # reached it via the dot form.
    db = _FakeDB()
    db.rows.append({
        "ticker": "BRK-B", "version": 2, "review_status": "published", "is_current": True,
        "business_model_summary": "Berkshire Hathaway es un conglomerado diversificado.",
        "moat": VALID_MOAT, "risks": VALID_RISKS, "last_updated_at": "2026-11-29T00:00:00Z",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_qualitative_content("BRK.B"))
    assert result is not None
    assert result["ticker"] == "BRK-B"


def test_nonexistent_ticker_returns_none_not_exception(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    assert _run(qcs.get_published_qualitative_content("ZZZZ")) is None


def test_transient_supabase_failure_degrades_to_none_never_blocks_ficha(monkeypatch):
    def _boom():
        raise ConnectionError("transient network blip")
    monkeypatch.setattr(qcs, "get_supabase", _boom)
    _clear_cache()

    # Must not raise — a failure here must never block the financial ficha.
    assert _run(qcs.get_published_qualitative_content("NVDA")) is None


def test_invalid_ticker_input_handled_safely(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    assert _run(qcs.get_published_qualitative_content("")) is None
    assert _run(qcs.get_published_qualitative_content("   ")) is None


# ── write flow: draft -> reviewed -> published ─────────────────────────────

def test_create_draft_sets_is_current_false_explicitly(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    row = _run(qcs.create_draft("MCD", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    assert row["review_status"] == "draft"
    assert row["is_current"] is False


def test_ai_draft_cannot_be_marked_reviewed_without_human_actor(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _run(qcs.create_draft("MCD", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))

    try:
        _run(qcs.mark_reviewed("MCD", 1, "ai_draft:claude-sonnet-5"))
        assert False, "should have raised"
    except qcs.QualitativeContentError as exc:
        assert "humano" in str(exc)


def test_ai_draft_cannot_be_marked_reviewed_with_blank_actor(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _run(qcs.create_draft("MCD", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))

    try:
        _run(qcs.mark_reviewed("MCD", 1, ""))
        assert False, "should have raised"
    except qcs.QualitativeContentError:
        pass


def test_full_flow_draft_review_publish_preserves_history(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    _run(qcs.create_draft("NVDA", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    _run(qcs.mark_reviewed("NVDA", 1, "diego@nuvosai.com"))
    assert db.rows[0]["review_status"] == "reviewed"

    published = _run(qcs.publish_version("NVDA", 1, "diego@nuvosai.com"))
    assert published["review_status"] == "published"
    assert published["is_current"] is True
    assert published["version"] == 2  # publish always inserts the NEXT version

    # Full history preserved — nothing deleted.
    assert len(db.rows) == 2
    v1 = next(r for r in db.rows if r["version"] == 1)
    assert v1["review_status"] == "reviewed"  # untouched, not mutated in place

    # And the published row is now genuinely readable.
    result = _run(qcs.get_published_qualitative_content("NVDA"))
    assert result is not None


def test_publish_version_invalidates_the_catalog_cache(monkeypatch):
    # Fase 13 (optimización de rendimiento, 2026-12-14): the catalog now
    # has its own 15-min cache (see test_radar_published_instruments_
    # catalog.py for the fresh-hit/empty-result cases) — this is the one
    # case that needs the full draft→reviewed→publish harness this file
    # already has: a ticker published DURING an already-cached window
    # must appear immediately, never wait out the TTL.
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    # MSFT published first — this is what gets cached, non-empty, so a
    # missing invalidation would plausibly serve this exact list forever.
    _run(qcs.create_draft("MSFT", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    _run(qcs.mark_reviewed("MSFT", 1, "diego@nuvosai.com"))
    _run(qcs.publish_version("MSFT", 1, "diego@nuvosai.com"))

    before = _run(qcs.get_published_instrument_catalog())
    assert [e["ticker"] for e in before] == ["MSFT"]  # now cached for ~15 min

    _run(qcs.create_draft("NVDA", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    _run(qcs.mark_reviewed("NVDA", 1, "diego@nuvosai.com"))
    _run(qcs.publish_version("NVDA", 1, "diego@nuvosai.com"))

    after = _run(qcs.get_published_instrument_catalog())
    tickers = [e["ticker"] for e in after]
    assert tickers == ["MSFT", "NVDA"]  # NVDA not masked by the pre-existing cached list


def test_publish_requires_reviewed_status_not_draft(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _run(qcs.create_draft("JPM", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))

    try:
        _run(qcs.publish_version("JPM", 1, "diego@nuvosai.com"))
        assert False, "should have raised — draft, not reviewed"
    except qcs.QualitativeContentError as exc:
        assert "reviewed" in str(exc)


def test_publish_without_human_actor_rejected(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _run(qcs.create_draft("JPM", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    _run(qcs.mark_reviewed("JPM", 1, "diego@nuvosai.com"))

    try:
        _run(qcs.publish_version("JPM", 1, "ai_draft:claude-sonnet-5"))
        assert False, "should have raised"
    except qcs.QualitativeContentError:
        pass


def test_republishing_supersedes_old_version_exactly_one_current(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    _run(qcs.create_draft("COST", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    _run(qcs.mark_reviewed("COST", 1, "diego@nuvosai.com"))
    _run(qcs.publish_version("COST", 1, "diego@nuvosai.com"))

    _run(qcs.create_draft("COST", "y" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    _run(qcs.mark_reviewed("COST", 3, "diego@nuvosai.com"))
    _run(qcs.publish_version("COST", 3, "diego@nuvosai.com"))

    current = [r for r in db.rows if r["ticker"] == "COST" and r.get("is_current")]
    assert len(current) == 1
    assert current[0]["version"] == 4
    assert len(db.rows) == 4  # all 4 rows preserved, nothing deleted


# ── validation ───────────────────────────────────────────────────────────

def test_draft_rejected_without_sufficient_evidence(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    bad_moat = [{**VALID_MOAT[0], "confidence": "alta", "source_name": ""}]  # material claim, no source
    try:
        _run(qcs.create_draft("ABBV", "x" * 25, bad_moat, VALID_RISKS, "ai_draft:claude-sonnet-5"))
        assert False, "should have raised"
    except qcs.QualitativeContentError as exc:
        assert "fuente" in str(exc).lower() or "evidencia" in str(exc).lower() or "source_name" in str(exc)


def test_draft_rejected_for_prescriptive_language(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    bad_risk = [{**VALID_RISKS[0], "explanation": "Deberías comprar esta acción ahora mismo."}]
    try:
        _run(qcs.create_draft("ABBV", "x" * 25, VALID_MOAT, bad_risk + VALID_RISKS[1:], "ai_draft:claude-sonnet-5"))
        assert False, "should have raised"
    except qcs.QualitativeContentError as exc:
        assert "prescriptivo" in str(exc)


def test_draft_rejected_with_too_few_risks(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    try:
        _run(qcs.create_draft("ABBV", "x" * 25, VALID_MOAT, VALID_RISKS[:1], "ai_draft:claude-sonnet-5"))
        assert False, "should have raised"
    except qcs.QualitativeContentError:
        pass


def test_validate_rejects_invented_future_date():
    errors = qcs.validate_qualitative_entries(
        "x" * 25, [{**VALID_MOAT[0], "source_document_date": "2099-01-01"}], VALID_RISKS
    )
    assert any("source_document_date" in e for e in errors)


def test_validate_accepts_null_dates_as_honest_unknown():
    errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS)
    assert errors == []


# ── leadership/industry (migration 126) ────────────────────────────────

VALID_LEADERSHIP = {
    "ceo": {"name": "Sundar Pichai", "role_explanation": "Dirige la empresa.",
            "source_name": "10-K más reciente", "confidence": "alta"},
    "capital_allocation": {"fiscal_year": "2025", "capex": 1, "source_name": "Comunicado de resultados"},
    "decisions": [{"decision": "Aumentar capex en infraestructura.", "outcome": "Crecimiento del segmento de nube.",
                    "source_name": "Comunicado de resultados"}],
    "watch": ["Próximo reporte trimestral."],
}

VALID_INDUSTRY = {
    "competitors": [{"segment": "Nube", "rivals": ["AWS", "Azure"], "source_name": "Synergy Research"}],
    "industry_shifts": [{"change": "Adopción de IA.", "what_it_means": "Cambia el comportamiento de búsqueda.",
                          "effect_on_company": "Impacto incierto.", "is_prediction": True,
                          "source_name": "Cobertura de prensa"}],
    "watch": ["Cuota de mercado del próximo trimestre."],
}


def test_validate_leadership_and_industry_none_is_valid_absence():
    errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS, None, None)
    assert errors == []


def test_validate_accepts_real_leadership_and_industry_shape():
    errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS, VALID_LEADERSHIP, VALID_INDUSTRY)
    assert errors == []


def test_validate_rejects_leadership_ceo_without_source():
    bad = {**VALID_LEADERSHIP, "ceo": {"name": "Sundar Pichai", "role_explanation": "x"}}
    errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS, bad, None)
    assert any("ceo" in e for e in errors)


def test_validate_rejects_leadership_decision_without_source():
    bad = {**VALID_LEADERSHIP, "decisions": [{"decision": "Aumentar capex."}]}
    errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS, bad, None)
    assert any("decisions" in e for e in errors)


def test_validate_rejects_industry_shift_missing_is_prediction():
    bad = {**VALID_INDUSTRY, "industry_shifts": [{"change": "x", "what_it_means": "y", "effect_on_company": "z"}]}
    errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS, None, bad)
    assert any("is_prediction" in e for e in errors)


def test_validate_rejects_prescriptive_language_inside_leadership():
    bad = {**VALID_LEADERSHIP, "ceo": {"name": "X", "role_explanation": "Deberías comprar ahora.",
                                        "source_name": "x", "confidence": "alta"}}
    errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS, bad, None)
    assert any("prescriptivo" in e for e in errors)


def test_create_draft_persists_leadership_and_industry(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    row = _run(qcs.create_draft(
        "GOOGL", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5",
        VALID_LEADERSHIP, VALID_INDUSTRY,
    ))
    assert row["leadership"] == VALID_LEADERSHIP
    assert row["industry"] == VALID_INDUSTRY


def test_create_draft_without_leadership_or_industry_still_works(monkeypatch):
    """A ticker can have real moat/risk content with no leadership/
    industry research yet — these two fields stay genuinely optional."""
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    row = _run(qcs.create_draft("JPM", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    assert row.get("leadership") is None
    assert row.get("industry") is None


def test_published_content_includes_leadership_and_industry(monkeypatch):
    db = _FakeDB()
    db.rows.append({
        "ticker": "GOOGL", "version": 1, "review_status": "published", "is_current": True,
        "business_model_summary": "x", "moat": VALID_MOAT, "risks": VALID_RISKS,
        "leadership": VALID_LEADERSHIP, "industry": VALID_INDUSTRY,
        "last_updated_at": "2026-11-16T00:00:00Z",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_qualitative_content("GOOGL"))
    assert result["leadership"] == VALID_LEADERSHIP
    assert result["industry"] == VALID_INDUSTRY


def test_published_content_leadership_industry_null_for_rows_predating_migration_126(monkeypatch):
    """A row inserted before migration 126 (no leadership/industry keys
    at all) must degrade to None, never raise and never fabricate {}."""
    db = _FakeDB()
    db.rows.append({
        "ticker": "GOOGL", "version": 1, "review_status": "published", "is_current": True,
        "business_model_summary": "x", "moat": VALID_MOAT, "risks": VALID_RISKS,
        "last_updated_at": "2026-11-12T00:00:00Z",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_qualitative_content("GOOGL"))
    assert result is not None
    assert result["leadership"] is None
    assert result["industry"] is None


# ── admin-latest read path (/admin/qualitative-review's content preview) ──

def test_admin_latest_returns_draft_content_invisible_to_public_read(monkeypatch):
    """get_latest_version_for_admin must surface draft content (unlike the
    public read path), so an admin reviewing it can see what they're about
    to approve."""
    db = _FakeDB()
    db.rows.append({
        "ticker": "MSFT", "version": 1, "review_status": "draft", "is_current": False,
        "business_model_summary": "x", "moat": VALID_MOAT, "risks": VALID_RISKS,
        "last_updated_at": "2026-11-18T00:00:00Z", "updated_by": "ai_draft:claude-sonnet-5",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    assert _run(qcs.get_published_qualitative_content("MSFT")) is None  # public: still invisible

    result = _run(qcs.get_latest_version_for_admin("MSFT"))
    assert result is not None
    assert result["review_status"] == "draft"
    assert result["version"] == 1
    assert result["business_model_summary"] == "x"


def test_admin_latest_returns_highest_version_when_several_exist(monkeypatch):
    db = _FakeDB()
    db.rows.append({
        "ticker": "GOOGL", "version": 3, "review_status": "draft", "is_current": False,
        "business_model_summary": "old", "moat": VALID_MOAT, "risks": VALID_RISKS,
        "last_updated_at": "2026-11-12T00:00:00Z",
    })
    db.rows.append({
        "ticker": "GOOGL", "version": 5, "review_status": "published", "is_current": True,
        "business_model_summary": "new", "moat": VALID_MOAT, "risks": VALID_RISKS,
        "last_updated_at": "2026-11-17T00:00:00Z",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_latest_version_for_admin("GOOGL"))
    assert result is not None
    assert result["version"] == 5
    assert result["business_model_summary"] == "new"


def test_admin_latest_returns_none_for_unknown_ticker(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    assert _run(qcs.get_latest_version_for_admin("ZZZZ")) is None


# ── 7 summary fields (migration 128/129) — Stage A, 2026-11-29/30 ────────
# business_model_summary_en, sells_summary[_en], customers_summary[_en],
# moat_summary[_en]: carrying the ~80-ticker catalog's full ES/EN prose
# through create_draft -> publish_version (RPC) -> get_published_*.

SUMMARY_FIELDS = {
    "business_model_summary_en": "Sells digital advertising and cloud services.",
    "sells_summary": "Publicidad digital, nube, hardware.",
    "sells_summary_en": "Digital advertising, cloud, hardware.",
    "customers_summary": "Anunciantes y empresas.",
    "customers_summary_en": "Advertisers and businesses.",
    "moat_summary": "Efectos de red en su plataforma de búsqueda.",
    "moat_summary_en": "Network effects across its search platform.",
}


def test_create_draft_persists_all_7_summary_fields(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    row = _run(qcs.create_draft(
        "GOOGL", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5",
        None, None, **SUMMARY_FIELDS,
    ))
    for field, value in SUMMARY_FIELDS.items():
        assert row[field] == value


def test_create_draft_without_summary_fields_still_works_same_as_before(monkeypatch):
    """Regression safety: a draft created with ONLY the original 5 fields
    (no migration-128 columns at all) must behave exactly as it did before
    this stage — every one of the 10 already-published tickers is exactly
    this case today."""
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    row = _run(qcs.create_draft("MCD", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    assert row["review_status"] == "draft"
    for field in SUMMARY_FIELDS:
        assert row.get(field) is None


def test_validate_rejects_prescriptive_language_in_any_summary_field():
    for field in SUMMARY_FIELDS:
        kwargs = {f: None for f in SUMMARY_FIELDS}
        kwargs[field] = "Deberías comprar esta acción ahora mismo."
        errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS, None, None, **kwargs)
        assert any(field in e and "prescriptivo" in e for e in errors), f"{field} should have been rejected: {errors}"


def test_validate_accepts_all_7_summary_fields_present():
    errors = qcs.validate_qualitative_entries("x" * 25, VALID_MOAT, VALID_RISKS, None, None, **SUMMARY_FIELDS)
    assert errors == []


def test_full_flow_publish_carries_summary_fields_through_the_rpc(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    _run(qcs.create_draft("GOOGL", "x" * 25, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5", None, None, **SUMMARY_FIELDS))
    _run(qcs.mark_reviewed("GOOGL", 1, "diego@nuvosai.com"))
    published = _run(qcs.publish_version("GOOGL", 1, "diego@nuvosai.com"))
    for field, value in SUMMARY_FIELDS.items():
        assert published[field] == value

    result = _run(qcs.get_published_qualitative_content("GOOGL"))
    assert result is not None
    for field, value in SUMMARY_FIELDS.items():
        assert result[field] == value


def test_published_content_summary_fields_null_for_rows_predating_migration_128(monkeypatch):
    """Every one of the 10 currently-published tickers is exactly this
    case — a real published row with no migration-128 columns at all.
    Must degrade to None for all 7, never raise, never fabricate a value."""
    db = _FakeDB()
    db.rows.append({
        "ticker": "MCD", "version": 1, "review_status": "published", "is_current": True,
        "business_model_summary": "x", "moat": VALID_MOAT, "risks": VALID_RISKS,
        "last_updated_at": "2026-09-01T00:00:00Z",
    })
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_qualitative_content("MCD"))
    assert result is not None
    for field in SUMMARY_FIELDS:
        assert result[field] is None


# ── Radar editorial standard v1.0 (2027-01-01) — structured-section shape ──
# Each of the 8 flat-prose summary fields can now carry EITHER the legacy
# string shape (everything above this point) OR a list of real sections:
# [{"heading": str, "paragraphs": [str, ...], "sources": [...]}]. No real
# row uses the new shape yet (migration 142, prepared not applied) — these
# tests only confirm validate_qualitative_entries/create_draft accept and
# persist it correctly, same as the legacy shape, without requiring the
# column type to actually be JSONB yet (the fake table stores whatever
# Python value it's given either way).

VALID_SECTION_SUMMARY = [
    {
        "heading": "Cómo genera ingresos",
        "paragraphs": [
            "Vende publicidad digital en sus plataformas de búsqueda y video.",
            "También ofrece servicios de cómputo en la nube a empresas.",
        ],
        "sources": [{"source_name": "10-K más reciente disponible", "source_document_date": None}],
    },
    {
        "heading": "Segmentos principales",
        "paragraphs": ["Publicidad, Google Cloud, y Other Bets son sus tres segmentos reportados."],
    },
]


def test_validate_accepts_structured_section_shape_for_any_summary_field():
    for field in ("business_model_summary",) + tuple(SUMMARY_FIELDS):
        kwargs = {f: None for f in SUMMARY_FIELDS}
        business_model_summary = "x" * 25
        if field == "business_model_summary":
            business_model_summary = VALID_SECTION_SUMMARY
        else:
            kwargs[field] = VALID_SECTION_SUMMARY
        errors = qcs.validate_qualitative_entries(business_model_summary, VALID_MOAT, VALID_RISKS, None, None, **kwargs)
        assert errors == [], f"{field} structured shape should have been accepted: {errors}"


def test_validate_rejects_empty_section_list():
    errors = qcs.validate_qualitative_entries([], VALID_MOAT, VALID_RISKS)
    assert any("business_model_summary" in e and "lista vacía" in e for e in errors)


def test_validate_rejects_section_missing_heading():
    bad = [{"paragraphs": ["Texto real."]}]
    errors = qcs.validate_qualitative_entries(bad, VALID_MOAT, VALID_RISKS)
    assert any("heading" in e for e in errors)


def test_validate_rejects_section_missing_paragraphs():
    bad = [{"heading": "Un título"}]
    errors = qcs.validate_qualitative_entries(bad, VALID_MOAT, VALID_RISKS)
    assert any("paragraphs" in e for e in errors)


def test_validate_rejects_section_with_empty_string_paragraph():
    bad = [{"heading": "Un título", "paragraphs": ["Real.", "   "]}]
    errors = qcs.validate_qualitative_entries(bad, VALID_MOAT, VALID_RISKS)
    assert any("paragraphs" in e for e in errors)


def test_validate_rejects_prescriptive_language_inside_section_paragraph():
    bad = [{"heading": "Un título", "paragraphs": ["Deberías comprar esta acción ahora mismo."]}]
    errors = qcs.validate_qualitative_entries(bad, VALID_MOAT, VALID_RISKS)
    assert any("prescriptivo" in e for e in errors)


def test_validate_rejects_prescriptive_language_inside_section_heading():
    bad = [{"heading": "Deberías comprar ahora", "paragraphs": ["Texto real."]}]
    errors = qcs.validate_qualitative_entries(bad, VALID_MOAT, VALID_RISKS)
    assert any("prescriptivo" in e for e in errors)


def test_validate_rejects_invented_looking_date_inside_section_source():
    bad = [{"heading": "Un título", "paragraphs": ["Texto real."], "sources": [{"source_document_date": "2099-01-01"}]}]
    errors = qcs.validate_qualitative_entries(bad, VALID_MOAT, VALID_RISKS)
    assert any("source_document_date" in e for e in errors)


def test_validate_rejects_non_dict_entry_in_section_list():
    errors = qcs.validate_qualitative_entries(["not a dict"], VALID_MOAT, VALID_RISKS)
    assert any("debe ser un objeto" in e for e in errors)


def test_create_draft_persists_structured_section_shape(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)

    row = _run(qcs.create_draft(
        "GOOGL", VALID_SECTION_SUMMARY, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5",
        None, None, moat_summary=VALID_SECTION_SUMMARY,
    ))
    assert row["business_model_summary"] == VALID_SECTION_SUMMARY
    assert row["moat_summary"] == VALID_SECTION_SUMMARY


def test_full_flow_publish_carries_structured_section_shape_through_the_rpc(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    monkeypatch.setattr(qcs, "get_fresh_supabase", lambda: db)
    _clear_cache()

    _run(qcs.create_draft("GOOGL", VALID_SECTION_SUMMARY, VALID_MOAT, VALID_RISKS, "ai_draft:claude-sonnet-5"))
    _run(qcs.mark_reviewed("GOOGL", 1, "diego@nuvosai.com"))
    published = _run(qcs.publish_version("GOOGL", 1, "diego@nuvosai.com"))
    assert published["business_model_summary"] == VALID_SECTION_SUMMARY

    result = _run(qcs.get_published_qualitative_content("GOOGL"))
    assert result is not None
    assert result["business_model_summary"] == VALID_SECTION_SUMMARY
