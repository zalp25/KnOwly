"""Автоматичне розпізнавання типу питання (легка евристика, без зовнішніх викликів).

Тип питання підказує моделі, як структурувати відповідь.
"""
import re

QUESTION_TYPES = {
    "definition": "Визначення / поняття",
    "comparison": "Порівняння",
    "howto": "Як зробити / процес",
    "why": "Пояснення причин",
    "calculation": "Задача / обчислення",
    "code": "Програмування / код",
    "interview": "Питання зі співбесіди",
    "general": "Загальне питання",
}

_RULES: list[tuple[str, str]] = [
    ("code", r"```|\bdef |\bclass |\bfunction\b|\bкод\w*|\bфункці\w+|\bалгоритм\w*|\bsql\b|\bpython\b|\bjava\w*|\bc#|\bc\+\+"),
    ("calculation", r"\bобчисл\w*|\bзнайд\w*|\bрозв.?яж\w*|\bрівнянн\w*|\bcalculate|\bsolve|\d+\s*[\+\-\*/\^=]\s*\d+"),
    ("comparison", r"\bрізниц\w*|\bвідмінн\w*|\bпорівня\w*|\bvs\.?\b|\bdifference|\bcompare"),
    ("definition", r"^\s*(що таке|що означає|визнач\w*|дай визначення|what is|what are|define)\b"),
    ("why", r"^\s*(чому|навіщо|з якої причини|why)\b"),
    ("howto", r"^\s*(як|яким чином|how)\b"),
    ("interview", r"\bспівбесід\w*|\binterview|\bрозкажіть про себе|\bваші сильні"),
]

_INTERROGATIVE = re.compile(
    r"^\s*(що|хто|де|коли|чому|навіщо|як|який|яка|яке|які|скільки|чи|what|who|where|when|why|how|which|is|are|can|does|do)\b",
    re.IGNORECASE,
)


def detect(text: str) -> dict:
    """Повертає {'type', 'label', 'is_question'}."""
    lowered = text.lower()
    qtype = "general"
    for name, pattern in _RULES:
        if re.search(pattern, lowered, re.IGNORECASE | re.MULTILINE):
            qtype = name
            break
    is_question = "?" in text or bool(_INTERROGATIVE.match(lowered))
    return {"type": qtype, "label": QUESTION_TYPES[qtype], "is_question": is_question}
