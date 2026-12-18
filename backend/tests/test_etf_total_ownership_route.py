"""Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership route, auth/wiring
guard. Mirrors test_portfolio_lab_route.py's static-text approach."""
from pathlib import Path

ROUTE_FILE = Path(__file__).resolve().parent.parent / "app" / "api" / "routes" / "etf_total_ownership.py"
MAIN_FILE = Path(__file__).resolve().parent.parent / "main.py"


class TestEtfTotalOwnershipRouteAuth:
    def test_requires_authenticated_user_not_admin(self):
        text = ROUTE_FILE.read_text(encoding="utf-8")
        assert "user: dict = Depends(get_current_user)" in text
        assert "require_premium_or_admin" not in text
        assert "_require_admin" not in text

    def test_simulate_route_is_post_only_stateless(self):
        text = ROUTE_FILE.read_text(encoding="utf-8")
        assert '@router.post("/simulate")' in text
        assert "get_supabase" not in text
        assert ".table(" not in text


class TestEtfTotalOwnershipRouterWired:
    def test_router_imported_and_included_in_main(self):
        text = MAIN_FILE.read_text(encoding="utf-8")
        assert "etf_total_ownership" in text
        assert 'app.include_router(etf_total_ownership.router' in text
