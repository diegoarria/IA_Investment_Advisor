# Nuvos Financial Intelligence Graph — Fase 2A: Backend de búsqueda y filtros

**Estado:** Implementado localmente. Sin tocar producción ni Supabase remoto, sin commits/push/deploy. Primera de las cuatro entregas de Fase 2 (2A backend → 2B web → 2C mobile → 2D relaciones/versiones visibles), cada una con aprobación separada.

## 1. Resumen ejecutivo

Se amplió `GET /api/library` con búsqueda de texto libre, filtro por ticker (incluyendo los de `entity_refs`, no solo la columna `ticker` primaria), y paginación real. Se añadió `GET /api/library/facets` para que la UI de 2B/2C pueda mostrar chips de filtro reales (tickers y tipos que el usuario realmente tiene), en vez de una lista decorativa. Un único archivo de código tocado (`library.py`), un archivo de pruebas nuevo, 13 pruebas nuevas, 50/50 en verde contando todo lo de Fase 1 junto con esto.

## 2. Decisión de diseño: filtrado en Python, no en el query string de PostgREST

Combinar "ticker coincide con la columna `ticker` O con algún valor de `entity_refs`" junto con "el texto coincide con `title` O `body`" requiere dos grupos OR independientes en la misma consulta. El comportamiento documentado de PostgREST es que múltiples parámetros `or=` se combinan con AND entre sí, pero **no hay ningún Postgres local accesible en este entorno para verificarlo contra el endpoint real** (mismo hallazgo que en la validación de Fase 1). En vez de enviar una suposición sin verificar, el filtrado por ticker/texto se hace en Python, sobre una traída acotada a 500 filas por usuario (`_SEARCH_FETCH_CAP`). Esto es correcto por construcción, se prueba con el mismo patrón de base de datos falsa que ya usa el resto de pruebas del Vault, y es consistente con el principio de Fase 0 de preferir búsqueda estructurada simple antes que mecanismos más frágiles.

## 3. Contrato de API

`GET /api/library` — parámetros añadidos (todos opcionales, retro-compatibles):
- `q`: texto libre, busca en `title` y `body`, sin distinguir mayúsculas/minúsculas.
- `offset`: paginación (nuevo).
- `ticker`/`item_type`/`limit`: ya existían, sin cambio de comportamiento cuando se usan solos.

Forma de la respuesta — **aditiva**, nunca quita el campo que ya existía:
```json
{"items": [...], "total": 5, "limit": 50, "offset": 0}
```
Antes solo devolvía `{"items": [...]}`. Cualquier cliente que lea `response.items` (el único que existe hoy, mobile) sigue funcionando exactamente igual; `total`/`limit`/`offset` son campos nuevos que un cliente que no los conoce simplemente ignora.

`GET /api/library/facets` — nuevo endpoint:
```json
{"item_types": [{"value": "note", "count": 7}], "tickers": [{"value": "AAPL", "count": 3}]}
```

## 4. Archivos

| Archivo | Cambio |
|---|---|
| `backend/app/api/routes/library.py` | `list_items` ampliado con `q`/`offset`/filtro por ticker+entity_refs; nuevo `get_facets` |
| `backend/tests/test_library_search_and_facets.py` (nuevo) | 13 pruebas: búsqueda, filtros combinados, paginación, aislamiento entre usuarios, facets |

Ningún otro archivo tocado — confirmado por `git diff --stat`.

## 5. Pruebas ejecutadas

```
ENV_FILE=.env.development pytest tests/test_library_entity_refs.py tests/test_vault_links_service.py \
  tests/test_library_ownership_and_contract.py tests/test_fase1_migrations_shape.py \
  tests/test_library_search_and_facets.py
→ 50 passed
```

## 6. Pendientes / riesgos

- Verificación real contra PostgREST de que el patrón `or=`+`or=` se combina con AND — no aplica aquí porque se evitó depender de eso; queda como antecedente documentado para cualquier futuro endpoint que sí necesite filtros compuestos a nivel de base de datos.
- `_SEARCH_FETCH_CAP=500`: si algún usuario supera las 500 entradas en su biblioteca, la búsqueda/paginación dejaría de ver las más antiguas. Razonable para el volumen actual (biblioteca personal), pero documentado para revisar si el uso real lo justifica.
- Compatibilidad Web/Mobile: no hay ningún cliente que use `q`/`offset`/`facets` todavía (eso es 2B/2C) — por diseño, nada se rompe mientras tanto.

## 7. Recomendación

2A lista para tu aprobación antes de empezar 2B (UI web).
