"""
Regresión — app.services.ai_service._false_transaction_claim (guardrail
preexistente de 2026-09-19/20). Diego, 2026-12-19: Fase 4D (escenario
5/rep1/OFF) expuso una sexta ocurrencia del mismo bug — "no veo ninguna
posición registrada en tu portafolio" (uso NEGADO, declarando ausencia de
datos) disparaba falsamente el guardrail de "afirmó una transacción que no
se aplicó", porque la regex sólo buscaba la palabra "registrada" sin
revisar si estaba negada. Corregido para que una negación inmediatamente
antes de la palabra de éxito descarte esa coincidencia específica, sin
afectar una afirmación de éxito real e independiente más adelante en el
mismo texto. No usa Claude ni red — prueba la función pura directamente.
"""
from app.services.ai_service import _false_transaction_claim


def test_negated_position_registered_is_not_a_false_claim():
    text = "No veo ninguna posición registrada en tu portafolio todavía, así que no sé a cuál te refieres."
    assert _false_transaction_claim(text, confirm_tool_applied=False) is False


def test_no_hay_ninguna_posicion_registrada_is_not_a_false_claim():
    text = "No hay ninguna posición registrada en tu portafolio en este momento."
    assert _false_transaction_claim(text, confirm_tool_applied=False) is False


def test_ningun_activo_registrado_is_not_a_false_claim():
    text = "Ningún activo registrado para este ticker en tu cuenta, ¿quieres que lo agregue?"
    assert _false_transaction_claim(text, confirm_tool_applied=False) is False


def test_real_unconfirmed_success_claim_still_flagged():
    """El caso que el guardrail existe para atrapar, sin cambios: el modelo
    afirma éxito sin que confirm_pending_financial_action lo haya aplicado.
    La palabra ancla (acciones) debe venir DESPUÉS de la palabra de éxito —
    así es como la regex original ya estaba diseñada (ver su docstring)."""
    text = "Registrado, Diego: GOOGL, 3 acciones."
    assert _false_transaction_claim(text, confirm_tool_applied=False) is True


def test_negation_does_not_suppress_an_independent_real_claim_later_in_text():
    """Una negación cerca de UNA coincidencia nunca debe neutralizar una
    afirmación de éxito real e independiente que aparece después."""
    text = (
        "No veo ninguna posición registrada en tu portafolio todavía. "
        "Registrado, Diego: GOOGL, 3 acciones compradas."
    )
    assert _false_transaction_claim(text, confirm_tool_applied=False) is True


def test_confirm_tool_applied_always_short_circuits_to_false():
    text = "No veo ninguna posición registrada. Tu compra de 3 acciones de GOOGL quedó registrada."
    assert _false_transaction_claim(text, confirm_tool_applied=True) is False


def test_pending_confirmation_request_still_exempt():
    """Regresión existente (2026-09-20): un mensaje que pide confirmar no
    puede simultáneamente marcarse como una afirmación falsa de éxito."""
    text = "Vas a comprar 3 acciones de GOOGL por $500. ¿Confirmas, Diego?"
    assert _false_transaction_claim(text, confirm_tool_applied=False) is False


def test_negated_claim_immediately_followed_by_real_claim_same_sentence_family():
    """Caso límite: negación y afirmación en frases consecutivas cortas,
    confirma que la ventana de negación no se extiende más allá de lo
    razonable hacia una coincidencia distinta."""
    text = (
        "No veo ninguna posición registrada en tu portafolio. "
        "Aparte de eso, confirmado, Diego: 5 acciones de TSLA."
    )
    assert _false_transaction_claim(text, confirm_tool_applied=False) is True
