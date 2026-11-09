import os

# На Windows без режиму розробника HF-кеш не може створювати symlinks — це не помилка, просто приховуємо попередження
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

from app.gui import run  # noqa: E402

if __name__ == "__main__":
    run()
