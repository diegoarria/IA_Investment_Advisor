"""Nuvos Vault, Fase 1 — entity_refs validation on library_items.
Covers the contract defined in app/api/routes/library.py: type-agnostic
multi-ticker association, bounded size, de-duplication, and rejection of
malformed tickers. Does not touch the DB — these are pure Pydantic
validator tests, the same split test_radar_thesis_service.py uses for its
own `validate_thesis_answers`."""
import pytest
from pydantic import ValidationError

from app.api.routes.library import LibraryItemCreate, LibraryItemUpdate, _validate_entity_refs


def _base_item(**overrides):
    payload = {"item_type": "note", "title": "Nota de prueba"}
    payload.update(overrides)
    return payload


def test_empty_entity_refs_is_valid_default():
    item = LibraryItemCreate(**_base_item())
    assert item.entity_refs == []


def test_valid_single_ticker_ref():
    item = LibraryItemCreate(**_base_item(entity_refs=[{"type": "ticker", "value": "aapl"}]))
    assert item.entity_refs == [{"type": "ticker", "value": "AAPL"}]


def test_multi_ticker_ref_for_a_comparison_style_item():
    item = LibraryItemCreate(**_base_item(
        entity_refs=[{"type": "ticker", "value": "VOO"}, {"type": "ticker", "value": "QQQ"}]
    ))
    assert {r["value"] for r in item.entity_refs} == {"VOO", "QQQ"}


def test_duplicate_refs_are_deduplicated():
    item = LibraryItemCreate(**_base_item(
        entity_refs=[{"type": "ticker", "value": "AAPL"}, {"type": "ticker", "value": "aapl"}]
    ))
    assert item.entity_refs == [{"type": "ticker", "value": "AAPL"}]


def test_too_many_refs_rejected():
    refs = [{"type": "ticker", "value": f"T{i}"} for i in range(11)]
    with pytest.raises(ValidationError):
        LibraryItemCreate(**_base_item(entity_refs=refs))


def test_unknown_ref_type_rejected():
    with pytest.raises(ValidationError):
        LibraryItemCreate(**_base_item(entity_refs=[{"type": "etf", "value": "VOO"}]))


def test_malformed_ticker_value_rejected():
    with pytest.raises(ValidationError):
        LibraryItemCreate(**_base_item(entity_refs=[{"type": "ticker", "value": "DROP TABLE"}]))


def test_non_dict_entry_rejected():
    with pytest.raises(ValidationError):
        LibraryItemCreate(**_base_item(entity_refs=["AAPL"]))


def test_update_entity_refs_is_optional_and_defaults_to_none():
    patch = LibraryItemUpdate(title="Nueva")
    assert patch.entity_refs is None


def test_update_entity_refs_validated_when_present():
    with pytest.raises(ValidationError):
        LibraryItemUpdate(entity_refs=[{"type": "ticker", "value": ""}])


def test_validate_entity_refs_helper_rejects_non_list():
    with pytest.raises(ValueError):
        _validate_entity_refs({"type": "ticker", "value": "AAPL"})
