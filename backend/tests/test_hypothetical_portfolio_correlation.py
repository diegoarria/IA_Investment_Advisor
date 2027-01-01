"""Nuvos Plus — Portfolio X-Ray Fase 3 (2027-01-01): hypothetical-portfolio
correlation entry point. `get_hypothetical_portfolio_correlation` reuses
`compute_portfolio_correlation` unchanged (no second math implementation,
just a DB-free wrapper) — exercised here with mocked price fetching, no
network, no Supabase. The route itself is covered by a static-text wiring
guard, same convention as test_portfolio_lab_route.py."""
import asyncio
from pathlib import Path
from unittest.mock import patch

import pytest

from app.services.portfolio_exposure import correlation as corr
from app.services.portfolio_exposure import service
from tests.test_portfolio_correlation import _daily_series

ROUTE_FILE = Path(__file__).resolve().parent.parent / "app" / "api" / "routes" / "portfolio_exposure.py"
MAIN_FILE = Path(__file__).resolve().parent.parent / "main.py"


class TestGetHypotheticalPortfolioCorrelation:
    @staticmethod
    def _run(weights, fetch_map, names=None, betas=None, name=None):
        betas = betas or {t: 1.0 for t in weights}
        names = names or {}
        with patch.object(corr, "fetch_adjusted_price_series",
                   side_effect=lambda t, start, end: fetch_map.get(t, {"series": [], "warnings": []})), \
             patch("app.services.financial_data_service.get_beta", side_effect=lambda t: betas.get(t)), \
             patch("app.services.company_names.company_name", side_effect=lambda t: names.get(t, t)):
            return asyncio.run(service.get_hypothetical_portfolio_correlation(weights, name))

    def test_never_touches_user_portfolio_by_construction(self):
        """The function signature itself has no user_id/portfolio_id — this
        test documents that invariant rather than trying to prove a
        negative about DB access."""
        import inspect
        sig = inspect.signature(service.get_hypothetical_portfolio_correlation)
        assert "user_id" not in sig.parameters
        assert "portfolio_id" not in sig.parameters

    def test_assembles_simplified_positions_never_fabricates_market_value(self):
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.6, "MSFT": 0.4}, fetch_map, names={"AAPL": "Apple", "MSFT": "Microsoft"})

        assert result["source"] == "hypothetical"
        assert result["total_value"] is None
        assert result["position_count"] == 2
        by_ticker = {p["ticker"]: p for p in result["positions"]}
        assert by_ticker["AAPL"]["name"] == "Apple"
        assert by_ticker["AAPL"]["weight_pct"] == pytest.approx(60.0)
        assert by_ticker["AAPL"]["shares"] is None
        assert by_ticker["AAPL"]["market_value"] is None
        assert by_ticker["AAPL"]["verifiable"] is True

    def test_reuses_the_real_correlation_engine_unchanged(self):
        """Same inputs through the real-portfolio path and the hypothetical
        path must produce the identical correlation number — this is the
        core architectural guarantee of Fase 3 (one engine, two callers)."""
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        weights = {"AAPL": 0.5, "MSFT": 0.5}
        with patch.object(corr, "fetch_adjusted_price_series",
                   side_effect=lambda t, start, end: fetch_map.get(t, {"series": [], "warnings": []})), \
             patch("app.services.financial_data_service.get_beta", side_effect=lambda t: 1.0):
            from app.services.portfolio_exposure.correlation import compute_portfolio_correlation
            direct = asyncio.run(compute_portfolio_correlation(weights))
        hypothetical = self._run(weights, fetch_map)
        assert hypothetical["full_correlation"] == direct["full_correlation"]
        assert hypothetical["risk"]["annualized_volatility_pct"] == direct["risk"]["annualized_volatility_pct"]

    def test_portfolio_name_passes_through(self):
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 1.0}, fetch_map, name="Mi estrategia tech")
        assert result["portfolio_name"] == "Mi estrategia tech"

    def test_no_name_is_none_not_a_fabricated_default(self):
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 1.0}, fetch_map)
        assert result["portfolio_name"] is None


class TestHypotheticalCorrelationRouteWiring:
    """Static-text wiring guard, same convention as
    test_portfolio_lab_route.py — no TestClient/Supabase mocking."""

    def test_route_requires_authenticated_user(self):
        text = ROUTE_FILE.read_text(encoding="utf-8")
        assert '@router.post("/correlation/hypothetical")' in text
        marker = text.index('@router.post("/correlation/hypothetical")')
        snippet = text[marker:marker + 1200]
        assert "user: dict = Depends(get_current_user)" in snippet

    def test_route_never_touches_user_portfolio_table(self):
        """Only the docstring may mention user_portfolio (to explain why it's
        structurally impossible) — the executable body must not reference it."""
        text = ROUTE_FILE.read_text(encoding="utf-8")
        marker = text.index('@router.post("/correlation/hypothetical")')
        end = text.index("\n\n\n@router.", marker + 1)
        snippet = text[marker:end]
        docstring_end = snippet.index('"""', snippet.index('"""') + 3) + 3
        body = snippet[docstring_end:]
        assert "user_portfolio" not in body
        assert ".table(" not in body

    def test_route_caps_at_ten_allocations(self):
        text = ROUTE_FILE.read_text(encoding="utf-8")
        marker = text.index('@router.post("/correlation/hypothetical")')
        snippet = text[marker:marker + 1500]
        assert "Máximo 10 activos" in snippet

    def test_router_included_in_main(self):
        text = MAIN_FILE.read_text(encoding="utf-8")
        assert "portfolio_exposure" in text
        assert 'app.include_router(portfolio_exposure.router' in text
