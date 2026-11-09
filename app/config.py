"""Налаштування застосунку. Значення читаються з файлу .env (див. .env.example)."""
import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _env(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


@dataclass(frozen=True)
class Settings:
    # Який провайдер моделі використовувати: anthropic | openai | local
    provider: str = _env("LLM_PROVIDER", "anthropic").lower()

    # Anthropic (Claude)
    anthropic_api_key: str = _env("ANTHROPIC_API_KEY")
    anthropic_model: str = _env("ANTHROPIC_MODEL", "claude-opus-5-5")

    # Будь-який OpenAI-сумісний API: OpenAI, OpenRouter, Ollama, LM Studio, vLLM...
    openai_api_key: str = _env("OPENAI_API_KEY")
    openai_base_url: str = _env("OPENAI_BASE_URL")  # порожньо = api.openai.com
    openai_model: str = _env("OPENAI_MODEL", "gpt-4o-mini")

    # Локальна модель через Hugging Face Transformers
    local_model: str = _env("LOCAL_MODEL", "Qwen/Qwen2.5-1.5B-Instruct")

    # Розпізнавання мовлення (faster-whisper)
    stt_device: str = _env("STT_DEVICE", "auto").lower()  # auto | cuda | cpu
    stt_compute_type: str = _env("STT_COMPUTE_TYPE")  # порожньо = float16 для GPU, int8 для CPU

    db_path: Path = BASE_DIR / "data" / "history.db"
    max_question_chars: int = 4000


settings = Settings()
