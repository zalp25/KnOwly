"""Підключення моделей для обробки тексту.

Кожен провайдер має однаковий інтерфейс: async-генератор stream(system, user, difficulty),
що віддає шматки тексту відповіді в реальному часі.

  anthropic — Claude через офіційний SDK `anthropic`
  openai    — будь-який OpenAI-сумісний API (OpenAI, OpenRouter, Ollama, LM Studio, vLLM...)
  local     — локальна модель Hugging Face Transformers (без інтернету)
"""
import asyncio
import threading
from typing import AsyncIterator

from .config import settings

# Глибина міркувань моделі залежно від обраного рівня складності
_EFFORT = {"basic": "low", "intermediate": "medium", "advanced": "high"}


class ProviderError(RuntimeError):
    pass


class AnthropicProvider:
    # Моделі, що підтримують серверний fallback при відмові класифікатора безпеки
    _FALLBACK_MODELS = {"claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-sonnet-5-5"}

    def __init__(self):
        import anthropic

        if not settings.anthropic_api_key:
            raise ProviderError("Не задано ANTHROPIC_API_KEY у файлі .env")
        self._anthropic = anthropic
        self.client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key)
        self.model = settings.anthropic_model

    async def stream(self, system: str, user: str, difficulty: str) -> AsyncIterator[str]:
        kwargs = dict(
            model=self.model,
            max_tokens=64000,
            system=system,
            messages=[{"role": "user", "content": user}],
            thinking={"type": "adaptive"},
            output_config={"effort": _EFFORT.get(difficulty, "medium")},
        )
        if self.model in self._FALLBACK_MODELS:
            kwargs["betas"] = ["server-side-fallback-2026-07-01"]
            kwargs["fallbacks"] = "default"
        try:
            async with self.client.beta.messages.stream(**kwargs) as s:
                async for text in s.text_stream:
                    yield text
                final = await s.get_final_message()
                if final.stop_reason == "refusal":
                    yield "\n\n_Модель відмовилась відповідати на це питання. Спробуйте переформулювати._"
                elif final.stop_reason == "max_tokens":
                    yield "\n\n_Відповідь обрізано через ліміт довжини._"
        except self._anthropic.AuthenticationError:
            raise ProviderError("Невірний ANTHROPIC_API_KEY")
        except self._anthropic.RateLimitError:
            raise ProviderError("Перевищено ліміт запитів до API, спробуйте трохи пізніше")
        except self._anthropic.APIStatusError as e:
            raise ProviderError(f"Помилка API ({e.status_code}): {e.message}")
        except self._anthropic.APIConnectionError:
            raise ProviderError("Немає з'єднання з API Anthropic")


class OpenAICompatibleProvider:
    def __init__(self):
        from openai import AsyncOpenAI
        import openai

        self._openai = openai
        # Локальні сервери (Ollama, LM Studio) не потребують ключа, але SDK вимагає непорожній рядок
        self.client = AsyncOpenAI(
            api_key=settings.openai_api_key or "not-needed",
            base_url=settings.openai_base_url or None,
        )
        self.model = settings.openai_model

    async def stream(self, system: str, user: str, difficulty: str) -> AsyncIterator[str]:
        try:
            resp = await self.client.chat.completions.create(
                model=self.model,
                messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
                stream=True,
            )
            async for chunk in resp:
                if chunk.choices and chunk.choices[0].delta.content:
                    yield chunk.choices[0].delta.content
        except self._openai.AuthenticationError:
            raise ProviderError("Невірний OPENAI_API_KEY")
        except self._openai.APIStatusError as e:
            raise ProviderError(f"Помилка API ({e.status_code}): {e.message}")
        except self._openai.APIConnectionError:
            raise ProviderError(f"Немає з'єднання з {settings.openai_base_url or 'api.openai.com'}")


class LocalTransformersProvider:
    def __init__(self):
        try:
            from transformers import AutoModelForCausalLM, AutoTokenizer
        except ImportError:
            raise ProviderError("Для локальної моделі встановіть: pip install -r requirements-local.txt")
        self.model = settings.local_model
        self.tokenizer = AutoTokenizer.from_pretrained(self.model)
        self.lm = AutoModelForCausalLM.from_pretrained(self.model, torch_dtype="auto", device_map="auto")
        self._lock = threading.Lock()  # одна генерація за раз

    async def stream(self, system: str, user: str, difficulty: str) -> AsyncIterator[str]:
        from transformers import TextIteratorStreamer

        prompt = self.tokenizer.apply_chat_template(
            [{"role": "system", "content": system}, {"role": "user", "content": user}],
            tokenize=False,
            add_generation_prompt=True,
        )
        inputs = self.tokenizer(prompt, return_tensors="pt").to(self.lm.device)
        streamer = TextIteratorStreamer(self.tokenizer, skip_prompt=True, skip_special_tokens=True)

        def run():
            with self._lock:
                self.lm.generate(**inputs, streamer=streamer, max_new_tokens=1024)

        threading.Thread(target=run, daemon=True).start()
        iterator = iter(streamer)
        sentinel = object()
        while True:
            text = await asyncio.to_thread(next, iterator, sentinel)
            if text is sentinel:
                break
            yield text


_PROVIDERS = {
    "anthropic": AnthropicProvider,
    "openai": OpenAICompatibleProvider,
    "local": LocalTransformersProvider,
}
_instance = None


def get_provider():
    """Створює провайдер ліниво (при першому питанні), щоб сервер стартував навіть без ключа."""
    global _instance
    if _instance is None:
        cls = _PROVIDERS.get(settings.provider)
        if cls is None:
            raise ProviderError(f"Невідомий LLM_PROVIDER='{settings.provider}'. Доступні: {', '.join(_PROVIDERS)}")
        _instance = cls()
    return _instance


def active_model_name() -> str:
    return {
        "anthropic": settings.anthropic_model,
        "openai": settings.openai_model,
        "local": settings.local_model,
    }.get(settings.provider, "?")
