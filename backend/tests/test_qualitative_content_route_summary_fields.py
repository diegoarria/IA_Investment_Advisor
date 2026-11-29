"""Stage A (2026-11-29/30, extending Nuvos Radar to the ~80-ticker
catalog): confirms the 7 summary fields added by migration 128
(business_model_summary_en, sells_summary[_en], customers_summary[_en],
moat_summary[_en]) actually reach the public API response and the
create_draft call, instead of being silently stripped by
QualitativeContentResponse's response_model or dropped by DraftRequest —
the exact bug this stage fixes. Also confirms backward compatibility: a
row/request with none of these 7 fields (every real row today, since
migration 128 hasn't been applied anywhere) still round-trips identically
to before this change.
"""
import asyncio

import app.api.routes.qualitative_content as route
import app.services.qualitative_content_service as qcs

SUMMARY_FIELDS = [
    "business_model_summary_en", "sells_summary", "sells_summary_en",
    "customers_summary", "customers_summary_en", "moat_summary", "moat_summary_en",
]


def _run(coro):
    return asyncio.run(coro)


# ── QualitativeContentResponse: the 7 fields must survive, not be stripped ──

def test_response_model_carries_all_7_summary_fields_when_present():
    row = {
        "ticker": "MSFT",
        "business_model_summary": "Vende software y servicios de nube.",
        "business_model_summary_en": "Sells software and cloud services.",
        "sells_summary": "Software, nube, hardware.",
        "sells_summary_en": "Software, cloud, hardware.",
        "customers_summary": "Empresas y consumidores.",
        "customers_summary_en": "Enterprises and consumers.",
        "moat_summary": "Efectos de red en su ecosistema.",
        "moat_summary_en": "Network effects across its ecosystem.",
        "moat": [], "risks": [], "leadership": None, "industry": None,
        "last_updated_at": "2026-11-29T00:00:00Z",
    }
    model = route.QualitativeContentResponse(**row)
    dumped = model.model_dump()
    for field in SUMMARY_FIELDS:
        assert dumped[field] == row[field]


def test_response_model_defaults_all_7_summary_fields_to_none_for_a_row_without_them():
    """A published row from before migration 128 (every real row today)
    simply doesn't have these keys — the model must default to None, not
    raise a validation error demanding them."""
    row = {
        "ticker": "GOOGL",
        "business_model_summary": "Vende publicidad digital.",
        "moat": [], "risks": [], "leadership": None, "industry": None,
        "last_updated_at": "2026-11-12T00:00:00Z",
    }
    model = route.QualitativeContentResponse(**row)
    dumped = model.model_dump()
    for field in SUMMARY_FIELDS:
        assert dumped[field] is None


# ── DraftRequest / create_draft route: the 7 fields must reach the service ──

class _FakeUser:
    @staticmethod
    def get(key):
        return "diego@nuvosai.com" if key == "email" else None


def test_draft_route_passes_all_7_summary_fields_to_create_draft(monkeypatch):
    monkeypatch.setattr(route, "_admin_emails", lambda: {"diego@nuvosai.com"})
    captured = {}

    async def _fake_create_draft(ticker, business_model_summary, moat, risks, updated_by,
                                  leadership=None, industry=None, business_model_summary_en=None,
                                  sells_summary=None, sells_summary_en=None, customers_summary=None,
                                  customers_summary_en=None, moat_summary=None, moat_summary_en=None):
        captured.update({
            "business_model_summary_en": business_model_summary_en,
            "sells_summary": sells_summary, "sells_summary_en": sells_summary_en,
            "customers_summary": customers_summary, "customers_summary_en": customers_summary_en,
            "moat_summary": moat_summary, "moat_summary_en": moat_summary_en,
        })
        return {"ticker": ticker, "version": 1, "review_status": "draft"}

    monkeypatch.setattr(qcs, "create_draft", _fake_create_draft)

    payload = route.DraftRequest(
        ticker="AAPL", business_model_summary="x" * 25, moat=[], risks=[],
        updated_by="ai_draft:claude-sonnet-5",
        business_model_summary_en="y" * 25, sells_summary="s", sells_summary_en="s_en",
        customers_summary="c", customers_summary_en="c_en",
        moat_summary="m", moat_summary_en="m_en",
    )
    result = _run(route.create_draft(payload, user={"email": "diego@nuvosai.com"}))

    assert result["ticker"] == "AAPL"
    assert captured == {
        "business_model_summary_en": "y" * 25,
        "sells_summary": "s", "sells_summary_en": "s_en",
        "customers_summary": "c", "customers_summary_en": "c_en",
        "moat_summary": "m", "moat_summary_en": "m_en",
    }


def test_draft_route_works_with_none_of_the_7_summary_fields_same_as_before():
    """Backward compatibility: a draft request carrying only the original
    5 fields (ticker/business_model_summary/moat/risks/updated_by) must
    still validate and construct exactly as it did before this stage."""
    payload = route.DraftRequest(
        ticker="JPM", business_model_summary="x" * 25, moat=[], risks=[],
        updated_by="ai_draft:claude-sonnet-5",
    )
    for field in SUMMARY_FIELDS:
        assert getattr(payload, field) is None
