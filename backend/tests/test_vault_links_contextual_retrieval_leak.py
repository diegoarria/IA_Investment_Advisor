"""Fase 5.1B / Vault redesign Fase A — prueba de regresión de seguridad,
escenario #4 de docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE5_1B_VAULT_
LINKS_SECURITY_AUDIT.md.

Pregunta que esta prueba responde: si una fila de `vault_links` inválida
llegara a existir (user_id=A, to_ref=<tesis de A>, pero from_item_id
apuntando a una nota PRIVADA de B — algo que `create_link()` bloquea hoy,
nunca invocado aquí a propósito), ¿el camino de LECTURA
(`list_links_for_target` → `contextual_retrieval_service._fetch_vault_
relaciones` → `gather_context`) detectaría eso, o inyectaría el título
real de la nota de B en el contexto que Arthur recibe sobre A?

Deliberadamente NO se usa `create_link()` para sembrar la fila — se
inserta directamente en el doble de base de datos, exactamente como
describe el escenario de la auditoría. Esto prueba el comportamiento
REAL del código de lectura.

Historial: cuando se escribió originalmente (Fase 5.1B), esta prueba
documentaba la fuga confirmada — `list_links_for_target` no re-verificaba
que `from_item_id` siguiera perteneciendo al usuario. Esa brecha fue
corregida en el Vault redesign Fase A (`vault_links_service.py`:
`list_links_for_target` y `_resolve_target` ahora filtran por
`user_id` también en la tabla destino). Esta prueba fue actualizada en
ese momento para confirmar la corrección en vez de documentar la fuga —
sigue sembrando la fila exactamente igual (sin pasar por create_link),
pero ahora afirma que el título de B NO aparece. Sin Claude, sin red, sin
base de datos real — mismo patrón de doble de Supabase que
test_vault_links_service.py."""
import asyncio
import uuid
from unittest.mock import AsyncMock, patch

import pytest

import app.services.vault_links_service as vault_links_svc
from app.services.contextual_retrieval_service import gather_context

USER_A = str(uuid.uuid4())
USER_B = str(uuid.uuid4())


def _run(coro):
    return asyncio.run(coro)


# ── Mismo doble de Supabase que tests/test_vault_links_service.py ────────
# (no reutilizado por import directo a propósito: esa clase vive dentro del
# archivo de pruebas de vault_links_service, no es parte pública del
# código de producción; se reproduce aquí, sin cambiar nada del código
# fuente, para mantener este archivo autocontenido).

class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self._filters: dict = {}
        self._limit = None

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, n):
        self._limit = n
        return self

    def execute(self):
        rows_list = self.db.tables.setdefault(self.name, [])
        matched = [r for r in rows_list if all(r.get(k) == v for k, v in self._filters.items())]
        if self._limit:
            matched = matched[: self._limit]
        return _FakeResult(matched)


class _FakeDB:
    def __init__(self):
        self.tables: dict[str, list[dict]] = {}

    def table(self, name):
        return _FakeTable(self, name)

    def seed(self, name, row):
        row = {**row}
        row.setdefault("id", str(uuid.uuid4()))
        self.tables.setdefault(name, []).append(row)
        return row["id"]


class TestVaultLinkOwnershipGapReachesArthursContext:
    """El escenario completo: A autenticado, tesis propia, vínculo
    sembrado directamente (sin pasar por create_link) hacia una nota
    privada de B. Desde el fix de Fase A, confirma que la fuga YA NO
    ocurre."""

    def test_an_invalid_vault_link_row_no_longer_leaks_bs_note_title_into_as_context(self):
        db = _FakeDB()
        monkeypatch_target = patch.object(vault_links_svc, "get_supabase", lambda: db)

        note_b_id = db.seed("library_items", {
            "user_id": USER_B, "title": "Nota privada de B: posición secreta en SOFI",
        })
        thesis_a_id = str(uuid.uuid4())

        # Sembrado DIRECTO del vínculo inválido — deliberadamente SIN pasar
        # por create_link(), que hoy rechazaría esto con HTTPException(404)
        # porque from_item_id no pertenece a USER_A. Esto reproduce
        # exactamente el escenario #4 de la auditoría: una fila que, por
        # construcción, nunca debería existir a través de la API real.
        db.seed("vault_links", {
            "user_id": USER_A,
            "from_item_id": note_b_id,
            "to_type": "thesis_version",
            "to_ref": thesis_a_id,
            "created_at": "2026-12-20T00:00:00Z",
        })

        thesis_a = {
            "id": thesis_a_id, "ticker": "AAPL", "version": 1,
            "thesis_summary": "Tesis real y legítima de A sobre AAPL.",
            "key_risks": [], "created_at": "2026-12-01T00:00:00Z",
        }

        with monkeypatch_target, \
             patch("app.services.market_data_service.detect_tickers", return_value=["AAPL"]), \
             patch("app.services.research.thesis_engine.get_user_current_thesis", new_callable=AsyncMock, return_value=thesis_a), \
             patch("app.services.research.thesis_engine.get_user_thesis_history", new_callable=AsyncMock, return_value=[]), \
             patch("app.api.routes.library.get_items_for_ticker", new_callable=AsyncMock, return_value=[]), \
             patch("app.services.investment_graph_service.get_company_timeline", new_callable=AsyncMock, return_value=([], None)), \
             patch("app.services.research.thesis_vs_reality_service.compute_quantitative_diff", new_callable=AsyncMock, return_value={"available": False, "reason": "no_historical_valuation"}), \
             patch("app.services.research.thesis_vs_reality_service.compute_risks_diff", new_callable=AsyncMock, return_value={"available": False, "reason": "no_published_content"}):
            # Deliberadamente NO se parchea
            # app.services.vault_links_service.list_links_for_target — es
            # la función real, de producción, bajo prueba. Esta es la
            # diferencia clave frente a tests/test_contextual_retrieval_
            # service.py, que sí la mockea (y por eso nunca podría exponer
            # este comportamiento).
            result = _run(gather_context(USER_A, "¿qué opinas de mi tesis de AAPL?"))

        assert result.prompt_block is not None

        # Desde el fix de Fase A: list_links_for_target ahora re-verifica
        # user_id en la tabla library_items antes de resolver el item, así
        # que una fila inválida (sembrada sin pasar por create_link) ya no
        # puede filtrar el título de B hacia el contexto de A.
        assert "Nota privada de B: posición secreta en SOFI" not in result.prompt_block, (
            "El título de la nota privada de B apareció en el contexto de "
            "A — la corrección de list_links_for_target/_resolve_target "
            "(Vault redesign Fase A) dejó de aplicarse o se rompió."
        )

    def test_create_link_itself_still_rejects_this_exact_cross_user_case(self):
        """Control: confirma que la ÚNICA puerta de escritura real
        (create_link) sigue rechazando este caso exacto — la fuga de la
        prueba anterior depende por completo de sembrar la fila sin pasar
        por ella. Sin esto, no quedaría claro si la vulnerabilidad es
        explotable hoy (no lo es, vía la API real) o sólo si algo externo
        a la aplicación llegara a escribir la fila."""
        db = _FakeDB()
        note_b_id = db.seed("library_items", {"user_id": USER_B, "title": "Nota privada de B"})
        thesis_a_id = db.seed("user_investment_theses", {"user_id": USER_A, "ticker": "AAPL"})

        with patch.object(vault_links_svc, "get_supabase", lambda: db):
            from fastapi import HTTPException
            with pytest.raises(HTTPException) as exc:
                _run(vault_links_svc.create_link(USER_A, note_b_id, "thesis_version", thesis_a_id))
            assert exc.value.status_code == 404
